import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { GET } from "./+server.js";

const mockEnv = vi.hoisted((): { VAPID_PUBLIC_KEY?: string } => ({}));
vi.mock("cloudflare:workers", () => ({ env: mockEnv }));

type GetEvent = Parameters<typeof GET>[0];

afterEach(() => {
  mockEnv.VAPID_PUBLIC_KEY = undefined;
});

describe("GET /push/vapid-key", () => {
  it("returns 503 when VAPID_PUBLIC_KEY is unset or empty", async () => {
    const missing = await GET({} as GetEvent);
    expect(missing.status).toBe(503);

    mockEnv.VAPID_PUBLIC_KEY = "";
    const empty = await GET({} as GetEvent);
    expect(empty.status).toBe(503);
  });

  it("returns the public key with no-store caching when configured", async () => {
    mockEnv.VAPID_PUBLIC_KEY = "BTestPublicKey";
    const res = await GET({} as GetEvent);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ publicKey: "BTestPublicKey" });
  });
});
