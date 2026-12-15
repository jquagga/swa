# <img src="static/favicon.svg" width="32" height="32" alt="Simple Weather icon"> Simple Weather

> Simple Weather is a progressive web app which queries the US National Weather Service API — or, worldwide, the Open-Meteo API — to provide a responsive weather forecast.

## ✨ [Demo](https://www.partlycloudy.org/)

> [!CAUTION]
> This should not be your only source of weather data and especially not the only source of severe weather alerts! The Open-Meteo (Global) workflow has no alerts or radar at all — only the NWS workflow shows active alerts.

## Features

- Two forecast sources, switchable in the top nav bar (choice persists):
  - **NWS** — US National Weather Service: current conditions hero with temperature, heat index / wind chill (when NWS provides them), wind, humidity, and precipitation chance; active alerts with app-badge count and optional Web Push severe-weather notifications (`Moderate`/`Severe`/`Extreme` alerts delivered even when the browser is closed); radar and watch/warning map overlays
  - **OpenMeteo** — worldwide Open-Meteo: current conditions hero (temperature + feels-like), next ~24 hours chart (temperature / feels-like / precipitation chance), and a 7-day forecast narrated in NWS Zone Forecast Product style — generated on-device by the bundled `src/lib/zfp/` library

> [!IMPORTANT]
> The narrative generated from the ZFP library for the OpenMeteo data is a beta and the data source does not include weather alerts. It is a start at applying the US NWS forecast narrative guidelines to the raw data provided from OpenMeteo however it is generated programatically in browser and has some limitations. For example, a hurricane isn't reportable via the OpenMeteo data so ZFP reports "Rain with wind gusts up to 79 mph".

- Use your current location (Geolocation API) or search for a city: both the NWS and OpenMeteo sides use the Open-Meteo geocoder (pick from up to 5 matches; GPS coordinates on the OpenMeteo side are reverse-labeled via OpenStreetMap Nominatim)
- _Forecast in English, Spanish, or French_ (switchable in the top nav bar; OpenMeteo narratives are translated too — NWS forecast content stays English, only the header chrome translates there) with metric / US-customary units toggle (defaults follow your browser locale)
- 7-day forecast cards and NOAA NWS radar (OpenFreeMap basemap, dark-mode aware)
- PWA with offline fallback: last forecast per location is cached in `localStorage`, service worker serves `/offline` when unreachable

## Getting started

### Prerequisites

- Node.js `^22.18.0 || ^24.11.0 || >=26.0.0` (required by the Vite+ CLI) and [pnpm](https://pnpm.io/) — this is a pnpm-only repo (`preinstall: only-allow pnpm`, `engine-strict=true`)

### Install and run locally

```sh
pnpm install
pnpm dev
```

### Useful commands

```sh
pnpm check     # typecheck (svelte-kit sync && svelte-check)
pnpm exec vp check  # Vite+ built-in: Oxfmt + Oxlint + tsrs type checks
pnpm format    # format all files with Oxfmt (`vp fmt`)
pnpm format:check  # verify formatting (`vp fmt --check`)
pnpm lint      # Oxlint + oxlint-plugin-svelte (`vp lint`)
pnpm test      # unit tests once (`vp test` / Vitest 5, `src/**/*.test.ts`)
pnpm test:watch  # unit tests in watch mode (`vp test watch`)
pnpm test:coverage  # unit tests with V8 coverage (`/coverage`, gitignored, thresholds enforced)
pnpm test:e2e  # Playwright Chromium smoke tests (`e2e/`)
pnpm build     # production build (`vp build`)
pnpm preview   # build + wrangler dev
pnpm deploy    # build + wrangler deploy (Cloudflare Workers)
pnpm cf-typegen  # regenerate src/worker-configuration.d.ts
```

> [!NOTE]
> CI (`.github/workflows/ci.yml`) verifies `pnpm format:check`, `pnpm lint`, `pnpm test:coverage`, `pnpm check`, `pnpm build`, `pnpm test:e2e`, and Lighthouse CI (`.lighthouserc.json`).

> [!NOTE]
> Tooling runs on [Vite+](https://viteplus.dev/) (`vite-plus` 1.9.0: Vite 8.4, Vitest 5.1.2, Oxlint, Oxfmt, tsrs). Lint, format, and commit-hook settings live in `vite.config.ts` (`lint` / `fmt` / `staged` blocks); `vitest.config.ts` keeps the test-only config. `vp test` is a built-in that runs tests once — use `pnpm exec vp run check` to run the package's `check` script instead of the built-in. The pre-commit hook runs `vp staged`.

## Usage

The top nav bar switches providers (**NWS** / **OpenMeteo**), UI language (English / Español / Français), and units (°C / °F, OpenMeteo pages only). Choices persist in `localStorage`. First-time visitors with a non-`en-US` browser language land on the OpenMeteo workflow; `en-US` lands on NWS.

NWS home page — pick one of the two options:

1. **Use my location** — asks for location permission and navigates to `/Weather?lat=&lon=` (coordinates are rounded to 4 decimals). Shows a hint if geolocation is blocked in the browser.
2. **Search by city** — a city or town name is enough, e.g. `Washington, DC`. Queries the Open-Meteo geocoder directly from the browser and offers up to 5 matches to pick from (NWS only covers US locations, so pick a US match).

OpenMeteo (`/global`) home page — same two-card layout:

1. **Use my location** — worldwide; GPS coordinates are reverse-labeled into a place name via the same-origin `/reverse` proxy (OpenStreetMap Nominatim), falling back to raw coordinates.
2. **Search for a city** — a city name is enough, e.g. `Berlin, Germany`. Queries the Open-Meteo geocoder directly from the browser and offers up to 5 matches to pick from.

Geolocation coordinates go directly from your browser to NWS or Open-Meteo (to fetch the forecast); city searches go directly to the Open-Meteo geocoder, and GPS coordinates on the OpenMeteo side pass through this app's `/reverse` proxy before being forwarded to Nominatim. Coordinates and place names you look up are shared with those providers to fetch data — otherwise nothing is stored unless you opt into Web Push alerts (which stores your browser's push subscription endpoint and forecast coordinates in Cloudflare KV until you turn alerts off).

On `/Weather`:

- The header shows `City, State`, coordinates, and when the forecast was updated (or an `Offline — showing cached forecast` notice)
- `← New search` returns home; `↻ Refresh` re-fetches the current coordinates
- **Severe weather notifications** lets you subscribe/unsubscribe this browser for NWS `Moderate`/`Severe`/`Extreme` alerts at the viewed coordinates (US-only; requires HTTPS and browser push support, or Home Screen installation on iOS Safari)
- Radar toggles control the NWS radar and watches/warnings overlays; tiles refresh about every 5 minutes

On `/global/weather`:

- Same header/refresh/offline behavior, plus a 7-day forecast narrated in NWS Zone Forecast Product style ("Thursday Night", "Friday Day", …) in your UI language
- No alerts, radar, or map — Open-Meteo provides none of those through this app

## How it works

- Fully client-rendered SvelteKit app (`ssr = false`, `prerender = true`) deployed to Cloudflare Workers via `@sveltejs/adapter-cloudflare`.
- `/Weather` renders extracted UI components from `src/lib/components/` (`ForecastHero`, `AlertsList`, `AlertsSubscribe`, `HourlyChart`, `RadarMap`) and fetches `api.weather.gov` directly from the browser: `points/{lat},{lon}` → `forecast` (7-day text) + `forecastGridData` (raw gridpoint numbers for the hourly chart: temperature, heat index, wind chill, precipitation chance, humidity, wind — converted from metric to US units, in parallel; alerts resolve independently so a slow alerts endpoint never blocks the forecast).
- **Web Push alerts (`docs/push.md`)**: `/push/vapid-key` and `/push/subscribe` read Cloudflare bindings/vars via `cloudflare:workers` `env` and store subscriptions in the `PUSH_SUBS` KV namespace. A companion cron Worker (`push-cron/`, every 5 minutes) shares that KV namespace and `src/lib/push-*.ts` (RFC 8291 `aes128gcm` encryption + VAPID JWTs) to poll NWS active alerts per ~1.1 km tile and deliver new `Moderate`/`Severe`/`Extreme` warnings to the service worker.
- `/global/weather` fetches `api.open-meteo.com` via the `openmeteo` SDK (`best_match` models, `timezone=auto`, `forecast_days=7`, dynamic `import()` so NWS pages never load it): hourly temperature, humidity, apparent temperature, precipitation/rain/showers/snowfall, cloud cover, wind + gusts, visibility. The framework-free `src/lib/zfp/` library slices the hourly data into 6am–6pm day / 6pm–6am night periods starting from the current period, then narrates each one ZFP-style (sky, PoP + qualifiers, temp categories + trends, 8-point wind + gusts, snow accumulations) in metric, converting to US units at display only when the locale calls for it; Spanish/French phrasing is seeded from the NWS AWIPS `Translator.py` tables (see `NOTICE`).
- UI strings are compiled with [Paraglide](https://paraglidejs.com/) (no localized URLs; sources in `messages/*.json`, Weblate-friendly) for English, Spanish, and French.
- `src/routes/reverse/+server.ts` is a thin proxy to OpenStreetMap Nominatim reverse-geocoding (`lat`/`lon` required, 10s timeout) for GPS place names; `src/routes/sitemap.xml/+server.ts` serves the prerendered sitemap, and `src/routes/+error.svelte` renders branded error pages.
- Chart.js is tree-shaken via shared `src/lib/chart-loader.ts` (`chart.js` core only, no `chart.js/auto`, dates via `Intl.DateTimeFormat` + category scale); MapLibre GL JS is lazy-loaded behind an `IntersectionObserver` in `RadarMap.svelte` with its worker via `?worker&url` + `setWorkerUrl`.
- Last forecast per 4-decimal tile is cached in `localStorage` (fresh for 1h, max 10 tiles, separate `swa:openmeteo:` namespace for the Global workflow); when a fetch fails the offline fallback also accepts snapshots up to 7 days old. The service worker is network-first for navigations (falls back to prerendered `/offline`), excludes Cloudflare asset control files (`/.assetsignore`, `/_headers`, `/_redirects`) from precaching, and never caches `/reverse`, `/push/*`, or `?` URLs so forecasts and keys stay fresh.
- Content-Security-Policy is generated by SvelteKit (`csp.mode: hash` in `vite.config.ts`) — do not add one to root `_headers`.
- `vite.config.ts` is the single tool config: `defineConfig` / `lazyPlugins` come from `vite-plus`, and the `lint`, `fmt`, and `staged` blocks replaced the old `eslint.config.js` / `prettier.config.js` (Svelte rules, Tailwind class sorting, and ignore patterns preserved). App plugins are wrapped in `lazyPlugins` so check/lint/fmt skip them. pnpm catalogs and overrides live in `pnpm-workspace.yaml`, and unit tests import from `vite-plus/test`.
- `src/service-worker.ts` has `/// <reference lib="webworker" />` so Vite+'s type-aware `vp check` can type-check it even though `tsconfig.json` excludes it from `svelte-check`.
- Styling is [Tailwind CSS](https://tailwindcss.com/) v4 (via `@tailwindcss/vite`): utility classes in markup plus a small `@layer base` / `@layer components` block in `src/lib/main.css` (typography, buttons, cards, inputs, chips, tables). Dark mode follows `prefers-color-scheme`; no `style=""` attributes so the CSP needs no `unsafe-inline`.

## Acknowledgments \ Tech Stack

- [National Weather Service Weather.gov API](https://www.weather.gov/documentation/services-web-api)
- [Open-Meteo Weather Forecast API](https://open-meteo.com/) (global forecasts, `best_match` models) + [Geocoding API](https://open-meteo.com/en/docs/geocoding-api) (worldwide city search, GeoNames data)
- Spanish/French forecast phrasing seeded from the NWS AWIPS `Translator.py` tables (Unidata AWIPS2 — see `NOTICE`)
- [Vite+](https://viteplus.dev/) (Vite 8 / Vitest 5 / Oxlint / Oxfmt / tsrs) for dev, build, test, lint, and format
- [SvelteKit](https://kit.svelte.dev/) + [Svelte](https://svelte.dev/)
- [Paraglide](https://paraglidejs.com/) for i18n (English / Español / Français)
- [Tailwind CSS](https://tailwindcss.com/) v4
- [chart.js](https://www.chartjs.org/)
- MapLibre GL JS with [OpenFreeMap](https://openfreemap.org/) basemaps and NOAA NWS radar / watch-warning WMS overlays
- Reverse-geocoding by [OpenStreetMap Nominatim](https://nominatim.openstreetmap.org/) (© OpenStreetMap contributors)
- Icon comes from [Meteocons](https://github.com/basmilius/weather-icons)
