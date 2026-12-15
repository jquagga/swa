import { describe, expect, it } from "vite-plus/test";
import { runPushCycle, type PushEnv } from "#lib/push-cycle.js";
import { subscriptionKey, type PushKv } from "#lib/push-store.js";
import { uint8ArrayToBase64Url } from "#lib/push-keys.js";

/** In-memory KV double honoring the structural PushKv interface. */
class FakeKv implements PushKv {
  store = new Map<string, { value: string; expirationTtl?: number }>();
  async get(key: string): Promise<string | null> {
    return this.store.get(key)?.value ?? null;
  }
  async put(key: string, value: string, options?: { expirationTtl?: number }) {
    this.store.set(key, { value, expirationTtl: options?.expirationTtl });
  }
  async delete(key: string) {
    this.store.delete(key);
  }
  async list(options?: { prefix?: string; limit?: number }) {
    const keys = [...this.store.keys()]
      .filter((k) => (options?.prefix ? k.startsWith(options.prefix) : true))
      .slice(0, options?.limit ?? 1000)
      .map((name) => ({ name }));
    return { keys };
  }
}

async function makeEnv(kv: FakeKv): Promise<PushEnv> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"],
  );
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as {
    kty: "EC";
    crv: "P-256";
    x: string;
    y: string;
    d: string;
  };
  return {
    PUSH_SUBS: kv,
    VAPID_PRIVATE_JWK: JSON.stringify(jwk),
    VAPID_SUBJECT: "mailto:alerts@example.com",
  };
}

async function addSub(
  kv: FakeKv,
  endpoint: string,
  latitude: number,
  longitude: number,
) {
  // Real P-256 point + 16-byte secret so ECDH/AES derivation succeeds.
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const p256dh = uint8ArrayToBase64Url(
    new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
  );
  const auth = uint8ArrayToBase64Url(
    crypto.getRandomValues(new Uint8Array(16)),
  );
  await kv.put(
    await subscriptionKey(endpoint),
    JSON.stringify({ endpoint, p256dh, auth, latitude, longitude }),
  );
}

const nwsAlerts = (features: unknown[], status = 200) =>
  new Response(JSON.stringify({ features }), { status });

const tornado = {
  properties: {
    id: "urn:oid:tornado-1",
    event: "Tornado Warning",
    severity: "Extreme",
    headline: "Take cover now.",
  },
};
const minor = {
  properties: {
    id: "urn:oid:advisory-1",
    event: "Wind Advisory",
    severity: "Minor",
  },
};

describe("runPushCycle", () => {
  it("sends only new, notifiable alerts once per subscriber", async () => {
    const kv = new FakeKv();
    const env = await makeEnv(kv);
    await addSub(kv, "https://push.example/a", 38.9001, -77.0001);
    await addSub(kv, "https://push.example/b", 38.9044, -77.0044);

    const calls: Array<{ url: string }> = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      calls.push({ url });
      if (url.includes("api.weather.gov")) {
        return nwsAlerts([tornado, minor]);
      }
      return new Response(null, { status: 201 });
    }) as typeof fetch;

    const first = await runPushCycle(env, fetchImpl, 1_700_000_000);
    // One NWS fetch per tile (both subs share it) + 2 push sends (only the
    // tornado: the advisory is below the severity floor).
    expect(calls.filter((c) => c.url.includes("api.weather.gov")).length).toBe(
      1,
    );
    expect(calls.filter((c) => c.url.includes("push.example")).length).toBe(2);
    expect(first.sent).toBe(2);
    expect(first.subscriptions).toBe(2);

    // State now includes BOTH active ids (notifiable or not), so the next
    // cycle with identical alerts sends nothing.
    calls.length = 0;
    const second = await runPushCycle(env, fetchImpl, 1_700_000_000);
    expect(second.sent).toBe(0);
    expect(calls.filter((c) => c.url.includes("push.example")).length).toBe(0);
  });

  it("deletes subscriptions whose endpoint is gone (404/410)", async () => {
    const kv = new FakeKv();
    const env = await makeEnv(kv);
    const gone = "https://push.example/gone";
    await addSub(kv, gone, 38.9, -77);
    await addSub(kv, "https://push.example/alive", 38.9, -77);

    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("api.weather.gov")) return nwsAlerts([tornado]);
      return new Response(null, { status: url.includes("gone") ? 404 : 201 });
    }) as typeof fetch;

    const stats = await runPushCycle(env, fetchImpl, 1_700_000_000);
    expect(stats.sent).toBe(1);
    expect(stats.deleted).toBe(1);
    const remaining = await kv.list({ prefix: "sub:" });
    expect(remaining.keys).toHaveLength(1);
    expect(remaining.keys[0].name).not.toBe(await subscriptionKey(gone));
  });

  it("skips a tile cleanly when the NWS fetch fails, keeping state", async () => {
    const kv = new FakeKv();
    const env = await makeEnv(kv);
    await addSub(kv, "https://push.example/a", 38.9, -77);
    await kv.put("state:38.90,-77.00", JSON.stringify(["urn:oid:old"]));

    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("api.weather.gov")) {
        return new Response("upstream down", { status: 503 });
      }
      throw new Error("must not push on failed NWS fetch");
    }) as typeof fetch;

    const stats = await runPushCycle(env, fetchImpl, 1_700_000_000);
    expect(stats.failed).toBe(1);
    expect(stats.sent).toBe(0);
    expect(await kv.get("state:38.90,-77.00")).toBe(
      JSON.stringify(["urn:oid:old"]),
    );
  });

  it("fails fast on a malformed VAPID private key without touching KV", async () => {
    const kv = new FakeKv();
    const stats = await runPushCycle(
      {
        PUSH_SUBS: kv,
        VAPID_PRIVATE_JWK: "not-json",
        VAPID_SUBJECT: "mailto:alerts@example.com",
      },
      (() => {
        throw new Error("fetch must not run");
      }) as typeof fetch,
      1_700_000_000,
    );
    expect(stats.failed).toBe(1);
  });
});
