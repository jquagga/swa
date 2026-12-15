import { createECDH } from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
// Reference implementation (Martin Thomson et al.) used as an independent
// check on our RFC 8291 output.
// @ts-expect-error no types published
import ece from "http_ece";
import {
  buildVapidAssertion,
  encryptPushPayload,
  MAX_PUSH_PAYLOAD_BYTES,
} from "#lib/push-crypto.js";
import {
  base64UrlToUint8Array,
  uint8ArrayToBase64Url,
} from "#lib/push-keys.js";

// RFC 8291 §5 / Appendix A — worked example.
const PLAINTEXT = "When I grow up, I want to be a watermelon";
const UA_PUBLIC =
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const UA_PRIVATE = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";
const AS_PUBLIC =
  "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const AS_PRIVATE = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
const SALT = "DGv6ra1nlYgDCS1FRnbzlw";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";
const EXPECTED_BODY =
  "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";

function ecPointParts(uncompressed: Uint8Array): { x: string; y: string } {
  return {
    x: uint8ArrayToBase64Url(uncompressed.subarray(1, 33)),
    y: uint8ArrayToBase64Url(uncompressed.subarray(33, 65)),
  };
}

async function senderKeypair() {
  const asPublic = base64UrlToUint8Array(AS_PUBLIC);
  const { x, y } = ecPointParts(asPublic);
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x, y, d: AS_PRIVATE },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  return { key, publicBytes: asPublic };
}

describe("encryptPushPayload", () => {
  it("reproduces RFC 8291 Appendix A byte-for-byte", async () => {
    const { key, publicBytes } = await senderKeypair();
    const encrypted = await encryptPushPayload(
      new TextEncoder().encode(PLAINTEXT),
      { p256dh: UA_PUBLIC, auth: AUTH },
      {
        salt: base64UrlToUint8Array(SALT),
        senderPrivateKey: key,
        senderPublicKey: publicBytes,
      },
    );
    expect(uint8ArrayToBase64Url(encrypted)).toBe(EXPECTED_BODY);
  });

  it("produces ciphertext the reference implementation can decrypt", async () => {
    const payload = new TextEncoder().encode("severe thunderstorm warning");
    const encrypted = await encryptPushPayload(payload, {
      p256dh: UA_PUBLIC,
      auth: AUTH,
    });
    const uaPrivate = createECDH("prime256v1");
    uaPrivate.setPrivateKey(Buffer.from(base64UrlToUint8Array(UA_PRIVATE)));
    const decrypted: Buffer = ece.decrypt(Buffer.from(encrypted), {
      version: "aes128gcm",
      authSecret: Buffer.from(base64UrlToUint8Array(AUTH)),
      privateKey: uaPrivate,
      dh: Buffer.from(base64UrlToUint8Array(AS_PUBLIC)),
    });
    expect(Buffer.from(decrypted).toString()).toBe(
      "severe thunderstorm warning",
    );
  });

  it("rejects payloads over the RFC 8030 limit", async () => {
    await expect(
      encryptPushPayload(new Uint8Array(MAX_PUSH_PAYLOAD_BYTES + 1), {
        p256dh: UA_PUBLIC,
        auth: AUTH,
      }),
    ).rejects.toThrow(/too large/);
  });

  it("rejects malformed subscription keys", async () => {
    await expect(
      encryptPushPayload(new Uint8Array(1), { p256dh: "AAAA", auth: AUTH }),
    ).rejects.toThrow(/p256dh/);
    await expect(
      encryptPushPayload(new Uint8Array(1), { p256dh: UA_PUBLIC, auth: "eA" }),
    ).rejects.toThrow(/auth secret/);
    await expect(
      encryptPushPayload(new Uint8Array(1), {
        p256dh: "not*base64",
        auth: AUTH,
      }),
    ).rejects.toThrow(/base64url/);
  });
});

describe("buildVapidAssertion", () => {
  it("signs an ES256 JWT whose claims and signature verify", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as {
      kty: "EC";
      crv: "P-256";
      x: string;
      y: string;
      d: string;
    };

    const now = 1_700_000_000;
    const { jwt, publicKey } = await buildVapidAssertion(
      "https://push.example.net/subscription/1",
      "mailto:alerts@example.com",
      jwk,
      now,
    );

    const [headerB64, claimsB64, signatureB64] = jwt.split(".");
    const decode = (segment: string) =>
      JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(segment)));
    expect(decode(headerB64)).toEqual({ typ: "JWT", alg: "ES256" });
    expect(decode(claimsB64)).toEqual({
      aud: "https://push.example.net",
      exp: now + 12 * 60 * 60,
      sub: "mailto:alerts@example.com",
    });

    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pair.publicKey,
      base64UrlToUint8Array(signatureB64) as BufferSource,
      new TextEncoder().encode(`${headerB64}.${claimsB64}`),
    );
    expect(ok).toBe(true);

    // k= parameter is the uncompressed point (0x04 || x || y), 65 bytes.
    const point = base64UrlToUint8Array(publicKey);
    expect(point.length).toBe(65);
    expect(point[0]).toBe(0x04);
  });
});
