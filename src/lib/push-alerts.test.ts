import { describe, expect, it } from "vite-plus/test";
import {
  alertIds,
  buildAlertNotification,
  isNotifiable,
  nwsAlertsUrl,
  selectNewAlerts,
  tileKey,
  type NwsAlertFeature,
} from "#lib/push-alerts.js";

const feature = (
  overrides: Record<string, string | null | undefined>,
): NwsAlertFeature => ({
  properties: {
    id: "urn:oid:1",
    event: "Tornado Warning",
    severity: "Extreme",
    headline: "A tornado has been sighted.",
    areaDesc: "Montgomery County",
    ...overrides,
  },
});

describe("alertIds", () => {
  it("dedupes and drops features without ids", () => {
    expect(
      alertIds([
        feature({ id: "a" }),
        feature({ id: "b" }),
        feature({ id: "a" }),
        feature({ id: null }),
        feature({ id: undefined }),
      ]),
    ).toEqual(["a", "b"]);
    expect(alertIds(undefined)).toEqual([]);
  });
});

describe("selectNewAlerts", () => {
  it("keeps only unseen ids, in order", () => {
    expect(selectNewAlerts(["a", "b", "c", "d"], ["b", "d"])).toEqual([
      "a",
      "c",
    ]);
    expect(selectNewAlerts(["a"], ["a"])).toEqual([]);
  });
});

describe("tileKey", () => {
  it("rounds to 2 decimals for fan-out", () => {
    expect(tileKey(38.9001, -77.0001)).toBe("38.90,-77.00");
    expect(tileKey(38.8951, -77.0364)).toBe("38.90,-77.04");
    expect(tileKey(-0.001, 180)).toBe("0.00,180.00");
  });
});

describe("isNotifiable", () => {
  it("pushes moderate and above", () => {
    expect(isNotifiable(feature({ severity: "Extreme" }))).toBe(true);
    expect(isNotifiable(feature({ severity: "Severe" }))).toBe(true);
    expect(isNotifiable(feature({ severity: "Moderate" }))).toBe(true);
    expect(isNotifiable(feature({ severity: "Minor" }))).toBe(false);
    expect(isNotifiable(feature({ severity: "Unknown" }))).toBe(false);
  });
});

describe("buildAlertNotification", () => {
  it("prefers the NWS headline, deep-links the forecast page", () => {
    const n = buildAlertNotification(feature({}), 38.9001, -77.0001);
    expect(n).toEqual({
      title: "Tornado Warning",
      body: "A tornado has been sighted.",
      url: "/Weather?lat=38.9001&lon=-77.0001",
      tag: "urn:oid:1",
    });
  });

  it("truncates long headlines and falls back without one", () => {
    const long = buildAlertNotification(
      feature({ headline: "x".repeat(300) }),
      0,
      0,
    );
    expect(long?.body.length).toBe(180);
    expect(long?.body.endsWith("…")).toBe(true);
    const fallback = buildAlertNotification(
      feature({ headline: null, severity: "Severe", areaDesc: "Fairfax" }),
      0,
      0,
    );
    expect(fallback?.body).toBe("Severe — Fairfax");
  });

  it("returns null without a stable id", () => {
    expect(buildAlertNotification(feature({ id: null }), 0, 0)).toBeNull();
  });
});

describe("nwsAlertsUrl", () => {
  it("points the active-alerts endpoint at the tile", () => {
    expect(nwsAlertsUrl(38.9, -77)).toContain(
      "api.weather.gov/alerts/active?status=actual&message_type=alert,update&point=38.9,-77",
    );
  });
});
