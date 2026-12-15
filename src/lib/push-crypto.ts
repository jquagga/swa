// RFC 8291 (Message Encryption for Web Push) over RFC 8188 ("aes128gcm"
// content coding), plus RFC 8292 (VAPID) assertions. Framework-free — used by
// the cron sender worker and unit tests. See Appendix A of RFC 8291 for the
// known-answer vector used in push-crypto.test.ts.

import {
  base64UrlToUint8Array,
  concatBytes,
  uint8ArrayToBase64Url,
} from "./push-keys.js";

const encoder = new TextEncoder();

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export const MAX_PUSH_PAYLOAD_BYTES = 3993;

async function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  bits: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    ikm as BufferSource,
    "HKDF",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: salt as BufferSource,
      info: info as BufferSource,
    },
    key,
    bits,
  );
  return new Uint8Array(derived);
}

export interface EncryptOptions {
  /** 16-byte salt — random when omitted (tests inject the RFC A.1 salt). */
  salt?: Uint8Array;
  /** Sender ECDH pair — random when omitted (tests inject the RFC A.1 key). */
  senderPrivateKey?: CryptoKey;
  senderPublicKey?: Uint8Array;
}

/**
 * Encrypt `payload` for the given subscription. Single record, no padding,
 * `rs` = 4096 as in the RFC example. Throws if the payload exceeds 3993
 * bytes (RFC 8030 §7.2).
 */
export async function encryptPushPayload(
  payload: Uint8Array,
  subscription: PushSubscriptionKeys,
  options: EncryptOptions = {},
): Promise<Uint8Array> {
  if (payload.length > MAX_PUSH_PAYLOAD_BYTES) {
    throw new Error(
      `push payload too large: ${payload.length} > ${MAX_PUSH_PAYLOAD_BYTES}`,
    );
  }
  const uaPublic = base64UrlToUint8Array(subscription.p256dh);
  const authSecret = base64UrlToUint8Array(subscription.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("p256dh must be a 65-byte uncompressed P-256 point");
  }
  if (authSecret.length !== 16) {
    throw new Error("auth secret must be 16 bytes");
  }

  const uaPublicKey = await crypto.subtle.importKey(
    "raw",
    uaPublic as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );

  let asPrivate: CryptoKey;
  let asPublicBytes: Uint8Array;
  if (options.senderPrivateKey && options.senderPublicKey) {
    asPrivate = options.senderPrivateKey;
    asPublicBytes = options.senderPublicKey;
  } else {
    const pair = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    asPrivate = pair.privateKey;
    asPublicBytes = new Uint8Array(
      await crypto.subtle.exportKey("raw", pair.publicKey),
    );
  }

  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaPublicKey },
      asPrivate,
      256,
    ),
  );

  // RFC 8291 §3.3 — HKDF-Extract(salt=auth_secret, IKM=ecdh_secret), then
  // HKDF-Expand with key_info; expanded to 32 bytes (SHA-256 length).
  const keyInfo = concatBytes(
    encoder.encode("WebPush: info"),
    Uint8Array.of(0x00),
    uaPublic,
    asPublicBytes,
  );
  const ikm = await hkdfSha256(ecdhSecret, authSecret, keyInfo, 256);

  // RFC 8188 §2 "aes128gcm" — PRK = HMAC-SHA-256(salt, IKM). Each derived
  // value performs its own extract (the salt is identical), so two independent
  // HKDF calls match the RFC's discrete HMAC steps exactly.
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
  // HKDF-Expand appends the 0x01 record counter itself, so the info here is
  // exactly the RFC's cek_info / nonce_info (… || 0x00) — no trailing 0x01.
  const cekInfo = concatBytes(
    encoder.encode("Content-Encoding: aes128gcm"),
    Uint8Array.of(0x00),
  );
  const nonceInfo = concatBytes(
    encoder.encode("Content-Encoding: nonce"),
    Uint8Array.of(0x00),
  );
  const cek = await hkdfSha256(ikm, salt, cekInfo, 128);
  const nonce = await hkdfSha256(ikm, salt, nonceInfo, 96);

  // RFC 8291 §4 — single record, padding delimiter 0x02 appended.
  const record = concatBytes(payload, Uint8Array.of(0x02));
  const cekKey = await crypto.subtle.importKey(
    "raw",
    cek as BufferSource,
    "AES-GCM",
    false,
    ["encrypt"],
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce as BufferSource },
      cekKey,
      record as BufferSource,
    ),
  );

  // Header: salt(16) || rs(4, big endian) || idlen(1) || keyid (65) = 86 bytes.
  const rs = new DataView(new ArrayBuffer(4));
  rs.setUint32(0, 4096, false);
  const header = concatBytes(
    salt,
    new Uint8Array(rs.buffer),
    Uint8Array.of(asPublicBytes.length),
    asPublicBytes,
  );
  return concatBytes(header, ciphertext);
}

/** Minimal ES256 JWK shape this module consumes (as stored in the cron secret). */
export interface EcPrivateJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
  d: string;
}

export async function importVapidPrivateKey(
  jwk: EcPrivateJwk,
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "jwk",
    jwk as JsonWebKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

export function vapidPublicKeyFromJwk(jwk: EcPrivateJwk): Uint8Array {
  return concatBytes(
    Uint8Array.of(0x04),
    base64UrlToUint8Array(jwk.x),
    base64UrlToUint8Array(jwk.y),
  );
}

export interface VapidAssertion {
  jwt: string;
  /** base64url-encoded uncompressed point, for the `k=` Authorization parameter. */
  publicKey: string;
}

/** RFC 8292 §2 — VAPID assertion JWT (ES256) for one push-service origin. */
export async function buildVapidAssertion(
  endpoint: string,
  subject: string,
  jwk: EcPrivateJwk,
  nowSeconds: number,
  lifetimeSeconds = 12 * 60 * 60,
): Promise<VapidAssertion> {
  const audience = new URL(endpoint).origin;
  const encode = (value: unknown) =>
    uint8ArrayToBase64Url(encoder.encode(JSON.stringify(value)));
  const signingInput = [
    encode({ typ: "JWT", alg: "ES256" }),
    encode({ aud: audience, exp: nowSeconds + lifetimeSeconds, sub: subject }),
  ].join(".");

  const key = await importVapidPrivateKey(jwk);
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(signingInput),
  );

  return {
    jwt: `${signingInput}.${uint8ArrayToBase64Url(new Uint8Array(signature))}`,
    publicKey: uint8ArrayToBase64Url(vapidPublicKeyFromJwk(jwk)),
  };
}
