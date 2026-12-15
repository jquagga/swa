// KV layout for push subscriptions, shared by the subscribe route (writes)
// and the cron sender (reads/deletes). Keys:
//   sub:<sha256(endpoint) hex>   — one PushSubscriptionRecord per endpoint
//   state:<lat2>,<lon2>          — alert ids already notified for a tile
// The structural KV interface keeps this importable without Workers types.

import type { PushSubscriptionKeys } from "./push-crypto.js";

export interface PushKv {
  get(key: string): Promise<string | null>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number },
  ): Promise<void>;
  delete(key: string): Promise<void | boolean>;
  list(options?: { prefix?: string; limit?: number }): Promise<{
    keys: Array<{ name: string }>;
  }>;
}

export interface PushSubscriptionRecord extends PushSubscriptionKeys {
  endpoint: string;
  latitude: number;
  longitude: number;
}

export const SUB_PREFIX = "sub:";
export const STATE_PREFIX = "state:";

export async function subscriptionKey(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(endpoint),
  );
  return (
    SUB_PREFIX +
    [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
  );
}

export const MAX_ENDPOINT_LENGTH = 2048;

function validateFlatRecord(body: unknown): PushSubscriptionRecord | null {
  if (typeof body !== "object" || body === null) return null;
  const endpoint = "endpoint" in body ? body.endpoint : undefined;
  const p256dh = "p256dh" in body ? body.p256dh : undefined;
  const auth = "auth" in body ? body.auth : undefined;
  const latitude = "latitude" in body ? body.latitude : undefined;
  const longitude = "longitude" in body ? body.longitude : undefined;
  if (
    typeof endpoint !== "string" ||
    !endpoint.startsWith("https://") ||
    endpoint.length > MAX_ENDPOINT_LENGTH
  )
    return null;
  if (typeof p256dh !== "string" || p256dh.length === 0 || p256dh.length > 256)
    return null;
  if (typeof auth !== "string" || auth.length === 0 || auth.length > 64)
    return null;
  if (
    typeof latitude !== "number" ||
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90
  )
    return null;
  if (
    typeof longitude !== "number" ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  )
    return null;
  return { endpoint, p256dh, auth, latitude, longitude };
}

/** Validates the CLIENT request body ({endpoint, keys:{p256dh,auth}, lat, lon}). */
export function parseSubscription(
  body: unknown,
): PushSubscriptionRecord | null {
  if (typeof body !== "object" || body === null) return null;
  const keys = "keys" in body ? body.keys : undefined;
  if (typeof keys !== "object" || keys === null) return null;
  return validateFlatRecord({
    endpoint: "endpoint" in body ? body.endpoint : undefined,
    p256dh: "p256dh" in keys ? keys.p256dh : undefined,
    auth: "auth" in keys ? keys.auth : undefined,
    latitude: "latitude" in body ? body.latitude : undefined,
    longitude: "longitude" in body ? body.longitude : undefined,
  });
}

/** Re-validates the flat record stored in KV (used by the cron cycle). */
export function readStoredRecord(raw: string): PushSubscriptionRecord | null {
  try {
    return validateFlatRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}
