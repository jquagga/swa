import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { DELETE, POST } from "./+server.js";
import type { PushKv, PushSubscriptionRecord } from "#lib/push-store.js";

const mockEnv = vi.hoisted(
  (): { PUSH_SUBS?: PushKv; VAPID_PUBLIC_KEY?: string } => ({}),
);
vi.mock("cloudflare:workers", () => ({ env: mockEnv }));

class FakeKv implements PushKv {
  store = new Map<string, string>();
  async get(key: string) {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string) {
    this.store.set(key, value);
  }
  async delete(key: string) {
    this.store.delete(key);
  }
  async list(options?: { prefix?: string; limit?: number }) {
    return {
      keys: [...this.store.keys()]
        .filter((k) => (options?.prefix ? k.startsWith(options.prefix) : true))
        .map((name) => ({ name })),
    };
  }
}

type PostEvent = Parameters<typeof POST>[0];

const validRecord = {
  endpoint: "https://push.example/sub/abc",
  keys: { p256dh: "Bkey", auth: "secret" },
  latitude: 38.9,
  longitude: -77,
};

function event(body: unknown) {
  return {
    request: new Request("http://localhost/push/subscribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as unknown as PostEvent;
}

afterEach(() => {
  mockEnv.PUSH_SUBS = undefined;
  mockEnv.VAPID_PUBLIC_KEY = undefined;
});

describe("POST /push/subscribe", () => {
  it("stores a valid subscription under the endpoint hash", async () => {
    const kv = new FakeKv();
    mockEnv.PUSH_SUBS = kv;
    const res = await POST(event(validRecord));
    expect(res.status).toBe(204);
    expect(kv.store.size).toBe(1);
    const record = JSON.parse(
      [...kv.store.values()][0],
    ) as PushSubscriptionRecord;
    expect(record.endpoint).toBe(validRecord.endpoint);
    expect(record.latitude).toBe(38.9);
    expect(record.p256dh).toBe("Bkey");
  });

  it("is idempotent per endpoint (re-subscribe overwrites)", async () => {
    const kv = new FakeKv();
    mockEnv.PUSH_SUBS = kv;
    await POST(event(validRecord));
    await POST(event({ ...validRecord, latitude: 40 }));
    expect(kv.store.size).toBe(1);
    const record = JSON.parse(
      [...kv.store.values()][0],
    ) as PushSubscriptionRecord;
    expect(record.latitude).toBe(40);
  });

  it("rejects bad payloads without touching KV", async () => {
    const kv = new FakeKv();
    mockEnv.PUSH_SUBS = kv;
    const cases: unknown[] = [
      null,
      "string",
      {
        endpoint: "http://insecure.example/x",
        keys: validRecord.keys,
        latitude: 1,
        longitude: 1,
      },
      { ...validRecord, keys: { p256dh: "", auth: "x" } },
      { ...validRecord, latitude: 91 },
      { ...validRecord, longitude: Number.NaN },
    ];
    for (const body of cases) {
      expect((await POST(event(body))).status).toBe(400);
    }
    expect(kv.store.size).toBe(0);
  });

  it("400s on non-JSON bodies", async () => {
    mockEnv.PUSH_SUBS = new FakeKv();
    const res = await POST({
      request: new Request("http://localhost/push/subscribe", {
        method: "POST",
        body: "not json",
      }),
    } as unknown as PostEvent);
    expect(res.status).toBe(400);
  });

  it("503s when the worker lacks the KV binding", async () => {
    mockEnv.PUSH_SUBS = undefined;
    const res = await POST(event(validRecord));
    expect(res.status).toBe(503);
  });
});

describe("DELETE /push/subscribe", () => {
  it("removes the stored subscription", async () => {
    const kv = new FakeKv();
    mockEnv.PUSH_SUBS = kv;
    await POST(event(validRecord));
    expect(kv.store.size).toBe(1);
    const res = await DELETE(event({ endpoint: validRecord.endpoint }));
    expect(res.status).toBe(204);
    expect(kv.store.size).toBe(0);
  });

  it("is silent for unknown endpoints and bad input", async () => {
    mockEnv.PUSH_SUBS = new FakeKv();
    expect(
      (await DELETE(event({ endpoint: "https://push.example/nope" }))).status,
    ).toBe(204);
    expect(
      (await DELETE(event({ endpoint: "not a url string?" }))).status,
    ).toBe(204);
    expect((await DELETE(event({}))).status).toBe(400);
  });
});
