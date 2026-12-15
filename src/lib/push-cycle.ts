// One pass of the push sender: read subscriptions, diff NWS alerts per tile,
// deliver new ones, prune dead endpoints. Runs in the companion cron worker
// (push-cron/) because adapter-cloudflare cannot host a `scheduled` handler.
// Injected fetch/KV make the whole cycle unit-testable.

import {
  alertIds,
  buildAlertNotification,
  isNotifiable,
  nwsAlertsUrl,
  selectNewAlerts,
  tileKey,
  type NwsAlertFeature,
  type NwsAlertsResponse,
} from "./push-alerts.js";
import {
  buildVapidAssertion,
  encryptPushPayload,
  type EcPrivateJwk,
  type VapidAssertion,
} from "./push-crypto.js";
import {
  readStoredRecord,
  STATE_PREFIX,
  SUB_PREFIX,
  type PushKv,
  type PushSubscriptionRecord,
} from "./push-store.js";

export interface PushEnv {
  PUSH_SUBS: PushKv;
  /** JSON EcPrivateJwk, set with `wrangler secret put VAPID_PRIVATE_JWK`. */
  VAPID_PRIVATE_JWK: string;
  /** `mailto:` contact — doubles as the NWS API user-agent contact. */
  VAPID_SUBJECT: string;
}

export interface PushCycleStats {
  subscriptions: number;
  tiles: number;
  sent: number;
  deleted: number;
  failed: number;
}

type FetchLike = typeof fetch;

const STATE_TTL_SECONDS = 48 * 60 * 60;
const MAX_ALERTS_PER_TILE = 10;
const NWS_USER_AGENT = "swa-push-cron (https://github.com/jquagga/swa)";

type SendOutcome = "sent" | "gone" | "failed";

async function sendPush(
  sub: PushSubscriptionRecord,
  notification: { title: string; body: string; url: string; tag: string },
  vapid: VapidAssertion,
  fetchImpl: FetchLike,
): Promise<SendOutcome> {
  try {
    const payload = new TextEncoder().encode(JSON.stringify(notification));
    const body = await encryptPushPayload(payload, sub);
    const res = await fetchImpl(sub.endpoint, {
      method: "POST",
      headers: {
        TTL: "3600",
        Urgency: "high",
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        Authorization: `vapid t=${vapid.jwt}, k=${vapid.publicKey}`,
      },
      body: body as BodyInit,
    });
    if (res.status === 404 || res.status === 410) return "gone";
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

export async function runPushCycle(
  env: PushEnv,
  fetchImpl: FetchLike = fetch,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<PushCycleStats> {
  const stats: PushCycleStats = {
    subscriptions: 0,
    tiles: 0,
    sent: 0,
    deleted: 0,
    failed: 0,
  };
  let jwk: EcPrivateJwk;
  try {
    jwk = JSON.parse(env.VAPID_PRIVATE_JWK) as EcPrivateJwk;
  } catch {
    stats.failed++;
    return stats;
  }

  const listed = await env.PUSH_SUBS.list({ prefix: SUB_PREFIX, limit: 1000 });
  const subs: Array<{ key: string; record: PushSubscriptionRecord }> = [];
  for (const { name } of listed.keys) {
    const raw = await env.PUSH_SUBS.get(name);
    if (!raw) continue;
    const record = readStoredRecord(raw);
    if (record) subs.push({ key: name, record });
  }
  stats.subscriptions = subs.length;
  if (subs.length === 0) return stats;

  const byTile = new Map<string, typeof subs>();
  for (const sub of subs) {
    const key = tileKey(sub.record.latitude, sub.record.longitude);
    const group = byTile.get(key);
    if (group) group.push(sub);
    else byTile.set(key, [sub]);
  }

  // One VAPID assertion per push-service origin (aud is the origin).
  const vapidCache = new Map<string, Promise<VapidAssertion>>();

  for (const [tile, members] of byTile) {
    stats.tiles++;
    const [latStr, lonStr] = tile.split(",");
    const latitude = Number(latStr);
    const longitude = Number(lonStr);

    let features: NwsAlertFeature[];
    try {
      const res = await fetchImpl(nwsAlertsUrl(latitude, longitude), {
        headers: { "User-Agent": NWS_USER_AGENT },
      });
      if (!res.ok) {
        stats.failed++;
        continue;
      }
      features = ((await res.json()) as NwsAlertsResponse).features ?? [];
    } catch {
      stats.failed++;
      continue;
    }

    const activeIds = alertIds(features);
    const stateKey = STATE_PREFIX + tile;
    const seenRaw = await env.PUSH_SUBS.get(stateKey);
    let seen: string[] = [];
    if (seenRaw) {
      try {
        const parsed: unknown = JSON.parse(seenRaw);
        seen = Array.isArray(parsed)
          ? parsed.filter((v): v is string => typeof v === "string")
          : [];
      } catch {
        seen = [];
      }
    }
    const newIds = new Set(selectNewAlerts(activeIds, seen));
    if (newIds.size === 0) continue;

    const toNotify = features
      .filter(
        (feature) =>
          newIds.has(feature.properties?.id ?? "") && isNotifiable(feature),
      )
      .slice(0, MAX_ALERTS_PER_TILE);

    for (const alert of toNotify) {
      for (const member of members) {
        const notification = buildAlertNotification(
          alert,
          member.record.latitude,
          member.record.longitude,
        );
        if (!notification) continue;
        const origin = new URL(member.record.endpoint).origin;
        let vapid = vapidCache.get(origin);
        if (!vapid) {
          vapid = buildVapidAssertion(
            member.record.endpoint,
            env.VAPID_SUBJECT,
            jwk,
            nowSeconds,
          );
          vapidCache.set(origin, vapid);
        }
        const outcome = await sendPush(
          member.record,
          notification,
          await vapid,
          fetchImpl,
        );
        if (outcome === "sent") stats.sent++;
        else if (outcome === "gone") {
          await env.PUSH_SUBS.delete(member.key);
          stats.deleted++;
        } else {
          stats.failed++;
        }
      }
    }

    // Mark every active id (not only the notified ones) as seen so
    // lower-severity alerts never become "new" on a later cycle.
    await env.PUSH_SUBS.put(stateKey, JSON.stringify(activeIds), {
      expirationTtl: STATE_TTL_SECONDS,
    });
  }

  return stats;
}
