import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

// All external APIs are stubbed so the suite is deterministic and offline-safe.
// The happy path walks: home -> city search -> /Weather forecast.

const LAT = 38.9;
const LON = -77.0;

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, json: body });
}

const pointsResponse = {
  properties: {
    cwa: "LWX",
    forecastOffice: "https://api.weather.gov/offices/LWX",
    forecastGridData: "https://api.weather.gov/gridpoints/LWX/96,70",
    forecast: "https://api.weather.gov/gridpoints/LWX/96,70/forecast",
    timeZone: "America/New_York",
    relativeLocation: {
      properties: { city: "Washington", state: "DC" },
    },
  },
};

const nowIso = new Date().toISOString();
const gridpointsResponse = {
  properties: {
    temperature: {
      uom: "wmoUnit:degC",
      values: [{ validTime: `${nowIso}/PT6H`, value: 12 }],
    },
    probabilityOfPrecipitation: {
      uom: "wmoUnit:percent",
      values: [{ validTime: `${nowIso}/PT6H`, value: 20 }],
    },
    relativeHumidity: {
      uom: "wmoUnit:percent",
      values: [{ validTime: `${nowIso}/PT6H`, value: 55 }],
    },
  },
};

const forecastResponse = {
  properties: {
    periods: [
      {
        number: 1,
        name: "Today",
        startTime: nowIso,
        isDaytime: true,
        temperature: 66,
        temperatureUnit: "F",
        shortForecast: "Sunny",
        detailedForecast: "Sunny, with a high near 66.",
        windSpeed: "5 mph",
        probabilityOfPrecipitation: { value: 10 },
        relativeHumidity: { value: 45 },
      },
    ],
  },
};

async function stubNws(page: Page) {
  await page.route("**/api.weather.gov/points/**", (route) =>
    json(route, pointsResponse),
  );
  await page.route("**/gridpoints/LWX/96,70/forecast", (route) =>
    json(route, forecastResponse),
  );
  await page.route("**/gridpoints/LWX/96,70", (route) =>
    json(route, gridpointsResponse),
  );
  await page.route("**/alerts/active*", (route) =>
    json(route, { features: [] }),
  );
}

test("home page loads with the NWS provider selected", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/Simple Weather/);
  await expect(
    page.getByRole("heading", { name: "Search by city" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "GitHub" })).toBeVisible();
});

test("city search stubbed with geocoder data navigates to the forecast", async ({
  page,
}) => {
  await page.route("https://geocoding-api.open-meteo.com/v1/search*", (route) =>
    json(route, {
      results: [
        {
          id: 1,
          name: "Washington",
          latitude: LAT,
          longitude: LON,
          country: "United States",
          admin1: "District of Columbia",
          timezone: "America/New_York",
        },
      ],
    }),
  );
  await stubNws(page);

  await page.goto("/");
  await page.locator("#city-input").fill("Washington");
  await page.getByRole("button", { name: /search/i }).click();
  await page
    .getByRole("button", { name: /Washington/ })
    .first()
    .click();

  await expect(page).toHaveURL(/\/Weather\?/);
  await expect(
    page.getByRole("heading", { name: "Washington, DC" }),
  ).toBeVisible();
  await expect(page.locator("#myChart")).toBeVisible();
  await expect(page.locator("#grid article")).toHaveCount(1);
});

test("offline fallback renders", async ({ page }) => {
  await page.goto("/offline");
  await expect(page.locator("body")).toContainText(/offline/i);
});

test("unknown route renders the branded error page", async ({ page }) => {
  await page.goto("/definitely-not-a-page");
  await expect(
    page.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Back to Simple Weather" }),
  ).toHaveAttribute("href", "/");
});

test("sitemap.xml lists public routes", async ({ request }) => {
  const res = await request.get("/sitemap.xml");
  expect(res.status()).toBe(200);
  const body = await res.text();
  expect(body).toContain("<loc>https://www.partlycloudy.org/</loc>");
  expect(body).toContain("<loc>https://www.partlycloudy.org/global</loc>");
});

test("push notifications card renders on /Weather even with no active alerts", async ({
  browser,
}) => {
  const context = await browser.newContext({ serviceWorkers: "allow" });
  const page = await context.newPage();
  try {
    await stubNws(page);
    await page.goto(`/Weather?lat=${LAT}&lon=${LON}`);
    await expect(
      page.getByRole("heading", { name: "Washington, DC" }),
    ).toBeVisible();
    await expect(page.locator("#alerts h2")).toHaveCount(0);
    await expect(page.getByTestId("alert-subscribe")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Severe weather notifications" }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test("push subscribe surfaces exact failure detail and rolls back local subscription on server error", async ({
  browser,
}) => {
  const context = await browser.newContext({ serviceWorkers: "allow" });
  const page = await context.newPage();
  try {
    let unsubscribedCalled = false;
    await page.addInitScript(() => {
      Object.defineProperty(Notification, "permission", {
        configurable: true,
        get: () => "default",
      });
      Notification.requestPermission = async () => "granted";
      const fakeSub = {
        endpoint: "https://push.example/sub/test-rollback",
        toJSON: () => ({ keys: { p256dh: "Bkey", auth: "secret" } }),
        unsubscribe: async () => {
          (window as unknown as { __unsubCalled?: boolean }).__unsubCalled =
            true;
          return true;
        },
      };
      const fakeReg = {
        pushManager: {
          getSubscription: async () => null,
          subscribe: async () => fakeSub,
        },
      };
      Object.defineProperty(navigator.serviceWorker, "ready", {
        configurable: true,
        get: () => Promise.resolve(fakeReg),
      });
    });
    await stubNws(page);
    await page.route("**/push/vapid-key", (route) =>
      json(route, {
        publicKey:
          "BNBKX1iYkg7IS2FI8_v0Y9KxVL6Oih_toR05TnuIRCK7XngFXfox7BcEYFjL_lKB8GEmy5znqVyiKumIWI1WfYE",
      }),
    );
    await page.route("**/push/subscribe", (route) =>
      json(route, { error: "kv failure" }, 500),
    );
    await page.goto(`/Weather?lat=${LAT}&lon=${LON}`);
    const btn = page.getByRole("button", { name: "Get severe weather alerts" });
    await expect(btn).toBeVisible();
    await btn.click();

    const alertBox = page.getByTestId("alert-subscribe").getByRole("alert");
    await expect(alertBox).toContainText("HTTP 500 (kv failure)");
    unsubscribedCalled = await page.evaluate(
      () =>
        (window as unknown as { __unsubCalled?: boolean }).__unsubCalled ===
        true,
    );
    expect(unsubscribedCalled).toBe(true);
  } finally {
    await context.close();
  }
});
