// Pure helpers for the push cron: which NWS alerts are new for a tile, and
// how to turn one into a notification. Framework-free (no Svelte / Paraglide)
// so the node-env unit suite can cover the cron worker's logic.

export interface NwsAlertProperties {
  id?: string | null;
  event?: string | null;
  severity?: string | null;
  urgency?: string | null;
  headline?: string | null;
  description?: string | null;
  areaDesc?: string | null;
}

export interface NwsAlertFeature {
  properties?: NwsAlertProperties;
}

export interface NwsAlertsResponse {
  features?: NwsAlertFeature[];
}

/** Stable alert ids, deduplicated, in API order. */
export function alertIds(features: NwsAlertFeature[] | undefined): string[] {
  const ids = new Set<string>();
  for (const feature of features ?? []) {
    const id = feature.properties?.id;
    if (id) ids.add(id);
  }
  return [...ids];
}

/** Ids in `active` that are absent from `seen`, preserving `active` order. */
export function selectNewAlerts(active: string[], seen: string[]): string[] {
  const seenSet = new Set(seen);
  return active.filter((id) => !seenSet.has(id));
}

/** ~1.1 km tiles: subscribers in one tile share a single NWS lookup. */
export function tileKey(latitude: number, longitude: number): string {
  // `+ 0` normalizes -0 so tiles straddling the equator/meridian agree.
  const round = (n: number): string =>
    (Math.round(n * 100) / 100 + 0).toFixed(2);
  return `${round(latitude)},${round(longitude)}`;
}

export interface AlertNotification {
  title: string;
  body: string;
  /** Deep link into the forecast page for this subscriber's coordinates. */
  url: string;
  /** Alert id: the browser replaces an existing notification with the same tag. */
  tag: string;
}

const MAX_BODY = 180;

export function buildAlertNotification(
  alert: NwsAlertFeature,
  latitude: number,
  longitude: number,
): AlertNotification | null {
  const props = alert.properties;
  const id = props?.id;
  if (!id) return null;
  const title = props?.event?.trim() || "Weather alert";
  const summary =
    props?.headline?.trim() ||
    [props?.severity, props?.areaDesc].filter(Boolean).join(" — ") ||
    "Tap to view the alert details.";
  const body =
    summary.length > MAX_BODY ? `${summary.slice(0, MAX_BODY - 1)}…` : summary;
  return {
    title,
    body,
    url: `/Weather?lat=${latitude.toFixed(4)}&lon=${longitude.toFixed(4)}`,
    tag: id,
  };
}

/** Only alerts that warrant a push: warnings/watches with real urgency. */
export function isNotifiable(alert: NwsAlertFeature): boolean {
  const severity = alert.properties?.severity?.toLowerCase();
  return (
    severity === "extreme" || severity === "severe" || severity === "moderate"
  );
}

export function nwsAlertsUrl(latitude: number, longitude: number): string {
  return `https://api.weather.gov/alerts/active?status=actual&message_type=alert,update&point=${latitude},${longitude}`;
}
