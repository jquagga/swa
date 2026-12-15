<script lang="ts">
  import { page } from "$app/state";
  import { parseAfdProduct } from "#lib/afd.js";
  import { shouldAutoLoadAfd } from "#lib/afd-state.js";
  import AlertsList from "#lib/components/AlertsList.svelte";
  import AlertsSubscribe from "#lib/components/AlertsSubscribe.svelte";
  import ForecastHero from "#lib/components/ForecastHero.svelte";
  import HourlyChart from "#lib/components/HourlyChart.svelte";
  import RadarMap from "#lib/components/RadarMap.svelte";
  import {
    buildHourlyChartData,
    type ChartData,
    type GridpointData,
  } from "#lib/grid.js";
  import {
    loadCachedSnapshot,
    saveCachedSnapshot,
    type AfdProduct,
    type ForecastData,
    type WeatherAlert,
    type WeatherPoint,
  } from "#lib/weather-cache.js";
  import { fetchData } from "#lib/weather-fetch.js";
  import { mapWeatherToEmoji } from "#lib/weather-emoji.js";

  let point = $state.raw<WeatherPoint>({});
  let alerts = $state.raw<WeatherAlert>({ features: [] });
  let forecast = $state.raw<ForecastData>({});
  let gridData = $state.raw<GridpointData>({});
  let NWSURL = $state("");
  let afd = $state.raw<AfdProduct | null>(null);
  // Office with an in-flight AFD request; at most one request per office is
  // ever started (see loadAfd).
  let afdLoadingOffice = $state<string | null>(null);
  let afdLoading = $derived(afdLoadingOffice !== null);
  let afdError = $state<string | null>(null);
  let afdFetchedOffice = $state<string | null>(null);
  // Office whose last automatic load failed. Kept separate from afdError so
  // a failure cannot re-arm the effect that starts loads (see
  // shouldAutoLoadAfd); retrying is an explicit user action.
  let afdFailedOffice = $state<string | null>(null);
  // User-visible open state of the AFD accordion, tracked so an office
  // change while it is open can restore it and load the new discussion
  // (a remounted <details> emits no toggle event on its own).
  let afdOpen = $state(false);
  let afdDetailsEl: HTMLDetailsElement | null = $state(null);
  let geolocationError = $state<string | null>(null);
  let isLoading = $state(true);
  let isOffline = $state(false);
  let hourlyForecastProcessed = $state(false);
  let fetchedAt: string | null = $state(null);
  // Monotonic identity for the active coordinate load. Async weather/alert
  // continuations must compare against it and drop stale results so an
  // older request can never overwrite a newer location's state or cache.
  let weatherRequestId = 0;

  const TOOLTIP_TITLE_OPTIONS: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };
  const HOUR_LABEL_OPTIONS: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    weekday: "short",
  };
  const SUN_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
  };

  // Forecast times belong to the forecast location, not the device: the same
  // U.S. location viewed from another timezone must still read local hours.
  // Fall back to the device timezone only when /points has no usable zone.
  let forecastTimeZone = $derived(
    point.properties?.timeZone?.trim() || undefined,
  );

  function formatterFor(
    options: Intl.DateTimeFormatOptions,
  ): Intl.DateTimeFormat {
    const timeZone = forecastTimeZone;
    if (timeZone) {
      try {
        return new Intl.DateTimeFormat("en-US", { ...options, timeZone });
      } catch {
        // Unknown timezone — fall through to the device default below.
      }
    }
    return new Intl.DateTimeFormat("en-US", options);
  }

  let tooltipTitleFmt = $derived(formatterFor(TOOLTIP_TITLE_OPTIONS));
  let hourLabelFmt = $derived(formatterFor(HOUR_LABEL_OPTIONS));
  let sunTimeFormatter = $derived(formatterFor(SUN_TIME_OPTIONS));

  function formatWith(formatter: Intl.DateTimeFormat, iso: string): string {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    try {
      return formatter.format(new Date(ms));
    } catch {
      return iso;
    }
  }

  function formatSunTime(
    iso: string | undefined,
    formatter: Intl.DateTimeFormat,
  ): string | null {
    if (!iso) return null;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return null;
    try {
      return formatter.format(new Date(ms));
    } catch {
      return null;
    }
  }

  function formatIso(iso: string): string {
    return formatWith(tooltipTitleFmt, iso);
  }

  let locationDisplay = $derived.by(() => {
    if (geolocationError) {
      return geolocationError;
    } else if (point.detail) {
      return `The weather.gov API has returned an error: ${point.detail}`;
    } else if (point.properties?.relativeLocation?.properties) {
      return `${point.properties.relativeLocation.properties.city}, ${point.properties.relativeLocation.properties.state}`;
    } else if (isLoading) {
      return "Loading weather data...";
    } else {
      return "No weather data available";
    }
  });

  let showLoading = $derived(isLoading && !point.properties);

  // Re-evaluated clock so the "next" sun event flips over at sunrise /
  // sunset even on long-open pages (tick only recomputes cheap deriveds).
  let nowMs = $state(Date.now());

  // Only the next sun event: sunrise while it is still upcoming, otherwise
  // today's sunset while the sun is up. After sunset the next sunrise is
  // tomorrow's, which the points response doesn't include, so nothing shows
  // rather than a stale time.
  let nextSunEvent = $derived.by(() => {
    const astro = point.properties?.astronomicalData;
    if (!astro) return null;
    const formatter = sunTimeFormatter;
    const now = nowMs;
    const sunriseMs = astro.sunrise ? Date.parse(astro.sunrise) : NaN;
    const sunsetMs = astro.sunset ? Date.parse(astro.sunset) : NaN;
    if (Number.isFinite(sunriseMs) && now < sunriseMs) {
      const time = formatSunTime(astro.sunrise, formatter);
      return time ? { kind: "rise" as const, time } : null;
    }
    if (Number.isFinite(sunsetMs) && now < sunsetMs) {
      const time = formatSunTime(astro.sunset, formatter);
      return time ? { kind: "set" as const, time } : null;
    }
    return null;
  });

  // WFO identifier (e.g. "TOP") driving the AFD product location and the
  // office briefing download. Prefer `cwa`, fall back to the trailing
  // segment of the forecastOffice URL.
  let officeId = $derived.by(() => {
    const cwa = point.properties?.cwa?.trim();
    if (cwa) return cwa.toUpperCase();
    const url = point.properties?.forecastOffice;
    if (url) {
      const id = url.split("/").filter(Boolean).pop();
      if (id) return id.toUpperCase();
    }
    return null;
  });

  let briefingUrl = $derived(
    officeId
      ? `https://api.weather.gov/offices/${officeId}/briefing/download/latest`
      : null,
  );

  // Parsed AFD blocks (paragraphs / lists / dividers) for readable rendering.
  let afdBlocks = $derived(
    afd?.productText ? parseAfdProduct(afd.productText) : [],
  );

  function saveCached(latitude: number, longitude: number): void {
    saveCachedSnapshot(latitude, longitude, {
      point,
      alerts,
      forecast,
      gridData,
      NWSURL,
    });
  }

  function loadCached(
    latitude: number,
    longitude: number,
  ): { savedAt: string } | null {
    const data = loadCachedSnapshot(latitude, longitude, { allowStale: true });
    if (!data) return null;
    point = data.point;
    alerts = data.alerts;
    forecast = data.forecast;
    gridData = data.gridData;
    NWSURL = data.NWSURL;
    hourlyForecastProcessed = true;
    isOffline = true;
    fetchedAt = data.savedAt;
    updateBadge();
    return { savedAt: data.savedAt };
  }

  type BadgingNavigator = Navigator & {
    setAppBadge?: (n: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };

  function ignoreRejection(promise: Promise<void> | undefined): void {
    void promise?.catch(() => {});
  }

  function updateBadge(): void {
    try {
      const nav = navigator as BadgingNavigator;
      const count = alerts.features?.length ?? 0;
      if (count > 0) {
        ignoreRejection(nav.setAppBadge?.(count));
      } else {
        ignoreRejection(nav.clearAppBadge?.());
      }
    } catch {
      // Badging is best-effort
    }
  }

  // The badge belongs to this page's alerts: clear it when navigating away
  // instead of leaving a stale count on the installed app icon.
  function clearBadge(): void {
    try {
      ignoreRejection((navigator as BadgingNavigator).clearAppBadge?.());
    } catch {
      // Badging is best-effort
    }
  }

  let hourlyChartData = $derived.by((): ChartData =>
    buildHourlyChartData(gridData.properties, hourLabelFmt, nowMs),
  );

  let chartReady = $derived(
    hourlyForecastProcessed && hourlyChartData.labels.length > 0,
  );

  let currentHero = $derived.by(() => {
    const daily = forecast.properties?.periods?.[0];
    const hasHourly = hourlyChartData.tempValues.length > 0;
    if (!hasHourly && !daily) return null;
    const heatIndex = hasHourly
      ? (hourlyChartData.heatIndexValues[0] ?? null)
      : null;
    const windChill = hasHourly
      ? (hourlyChartData.windChillValues[0] ?? null)
      : null;
    return {
      temperature: hasHourly
        ? hourlyChartData.tempValues[0]
        : (daily?.temperature ?? 0),
      temperatureUnit: "F",
      heatIndex,
      windChill,
      shortForecast: daily?.shortForecast ?? "",
      windSpeed: hasHourly
        ? hourlyChartData.windLabels[0]
        : (daily?.windSpeed ?? "—"),
      humidity: hasHourly
        ? hourlyChartData.humidityValues[0]
        : (daily?.relativeHumidity.value ?? null),
      pop: hasHourly
        ? hourlyChartData.popValues[0]
        : (daily?.probabilityOfPrecipitation?.value ?? null),
      isDaytime: daily?.isDaytime ?? true,
      dailyName: daily?.name ?? null,
      dailyHighLow: daily
        ? `${daily.isDaytime ? "High" : "Low"} ${daily.temperature}°`
        : null,
    };
  });

  async function refreshForecast(): Promise<void> {
    const parsed = parseCoords();
    if (!parsed.ok) return;
    const requestId = ++weatherRequestId;
    // Radar state lives inside RadarMap, which clearLocationState does not
    // touch, so a same-coordinate refresh keeps the working map instead of
    // re-arming its loading placeholder.
    clearLocationState();
    geolocationError = null;
    isLoading = true;
    try {
      await processWeather(parsed.latitude, parsed.longitude, requestId);
    } catch (error) {
      // A newer location request may have started while the refresh was
      // pending; never let this stale failure overwrite its data, error,
      // or loading state.
      if (!isCurrentRequest(requestId)) return;
      console.error("Error refreshing weather data:", error);
      const cached = loadCached(parsed.latitude, parsed.longitude);
      if (!cached) {
        geolocationError = "Unable to refresh weather data. Please try again.";
      }
      isLoading = false;
    }
  }

  // Derived from the URL only (not from loaded point data) so the map can
  // mount in parallel with the forecast and be keyed/recreated per location.
  let mapCoords = $derived.by(() => {
    const latStr = page.url.searchParams.get("lat");
    const lonStr = page.url.searchParams.get("lon");
    if (!latStr?.trim() || !lonStr?.trim()) return null;
    const lat = Number(latStr);
    const lon = Number(lonStr);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return { lat, lon };
  });

  $effect(() => {
    const timer = setInterval(() => {
      nowMs = Date.now();
    }, 60_000);
    return () => clearInterval(timer);
  });

  $effect(() => () => {
    // Invalidate in-flight continuations (notably fetchAlertsAsync) before
    // clearing the badge: a late alert response must not restore the
    // departed location's count after the page is gone.
    weatherRequestId++;
    clearBadge();
  });

  $effect(() => {
    // Load the discussion when the accordion opens, and when the office
    // changes while it is open: navigating remounts the <details> (still
    // open per afdOpen) without emitting a toggle event. Failures are
    // recorded in afdFailedOffice so this effect cannot retry itself.
    const status = {
      fetchedOffice: afdFetchedOffice,
      loadingOffice: afdLoadingOffice,
      failedOffice: afdFailedOffice,
      hasProduct: afd !== null,
    };
    if (!shouldAutoLoadAfd(status, officeId, afdOpen)) return;
    if (afdDetailsEl && !afdDetailsEl.open) afdDetailsEl.open = true;
    void loadAfd(true);
  });

  function isCurrentRequest(requestId: number): boolean {
    return requestId === weatherRequestId;
  }

  function clearLocationState(): void {
    point = {};
    alerts = { features: [] };
    clearBadge();
    forecast = {};
    gridData = {};
    NWSURL = "";
    afd = null;
    afdLoadingOffice = null;
    afdError = null;
    afdFetchedOffice = null;
    afdFailedOffice = null;
    hourlyForecastProcessed = false;
    isOffline = false;
    fetchedAt = null;
  }

  async function processWeather(
    latitude: number,
    longitude: number,
    requestId: number,
  ): Promise<void> {
    try {
      const pointData = await fetchData<WeatherPoint>(
        `https://api.weather.gov/points/${latitude},${longitude}`,
      );
      if (!isCurrentRequest(requestId)) return;

      if (!pointData.properties) {
        throw new Error("Invalid location data received");
      }
      point = pointData;

      const gridUrl = pointData.properties.forecastGridData;
      const forecastUrl = pointData.properties.forecast;
      if (!gridUrl || !forecastUrl) {
        throw new Error("Invalid location data received");
      }

      const [gridpointData, weeklyForecastData] = await Promise.all([
        fetchData<GridpointData>(gridUrl),
        fetchData<ForecastData>(forecastUrl),
      ]);
      if (!isCurrentRequest(requestId)) return;

      gridData = gridpointData;
      forecast = weeklyForecastData;

      hourlyForecastProcessed = true;
      isOffline = false;
      fetchedAt = new Date().toISOString();
      geolocationError = null;

      NWSURL = `https://forecast.weather.gov/MapClick.php?lat=${latitude}&lon=${longitude}`;

      // Paint the forecast now; alerts resolve independently so a slow
      // alerts endpoint never delays the forecast or cache.
      saveCached(latitude, longitude);
      void fetchAlertsAsync(latitude, longitude, requestId);
    } catch (error) {
      console.error("Error in processWeather:", error);
      throw error;
    } finally {
      if (isCurrentRequest(requestId)) {
        isLoading = false;
      }
    }
  }

  // Lazily fetch the latest Area Forecast Discussion for this office when
  // the accordion opens. Cached per office so toggling never refetches;
  // a failed load retries on the next open. The requesting office is
  // captured up front and rechecked before committing: a late response
  // from a previous office is dropped, and only one request per office is
  // ever in flight so a failed retry can't hide a loaded discussion.
  async function loadAfd(isOpen: boolean): Promise<void> {
    if (!isOpen || !officeId) return;
    if (afdFetchedOffice === officeId && afd) return;
    if (afdLoadingOffice === officeId) return;
    const requestOffice = officeId;
    afdLoadingOffice = requestOffice;
    afdError = null;
    afdFailedOffice = null;
    try {
      const data = await fetchData<AfdProduct>(
        `https://api.weather.gov/products/types/AFD/locations/${requestOffice}/latest`,
      );
      if (officeId !== requestOffice) return;
      afd = data;
      afdFetchedOffice = requestOffice;
    } catch (error) {
      if (officeId !== requestOffice) return;
      console.error("Error fetching AFD:", error);
      afdError =
        "Unable to load the Area Forecast Discussion. Please try again.";
      // Remember the failure so the auto-load effect stays quiet until the
      // user explicitly retries (which calls this function directly).
      afdFailedOffice = requestOffice;
    } finally {
      if (afdLoadingOffice === requestOffice) afdLoadingOffice = null;
    }
  }

  async function fetchAlertsAsync(
    latitude: number,
    longitude: number,
    requestId: number,
  ): Promise<void> {
    try {
      const alertsData = await fetchData<WeatherAlert>(
        `https://api.weather.gov/alerts/active?status=actual&message_type=alert,update&point=${latitude},${longitude}`,
      );
      // Drop stale responses and never cache alerts under the wrong tile:
      // only the still-active request may commit and re-save its own tile.
      if (!isCurrentRequest(requestId)) return;
      alerts = alertsData;
      updateBadge();
      saveCached(latitude, longitude);
    } catch (error) {
      console.error("Error fetching alerts:", error);
      if (isCurrentRequest(requestId)) {
        alerts = { features: [] };
        updateBadge();
      }
    }
  }

  function parseCoords():
    | { ok: true; latitude: number; longitude: number }
    | { ok: false; reason: string } {
    const lat = page.url.searchParams.get("lat");
    const lon = page.url.searchParams.get("lon");

    if (!lat?.trim() || !lon?.trim()) {
      return {
        ok: false,
        reason: "No location provided. Please go back and try again.",
      };
    }
    const latitude = Number(lat);
    const longitude = Number(lon);
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return {
        ok: false,
        reason: "Invalid location coordinates. Please go back and try again.",
      };
    }
    return { ok: true, latitude, longitude };
  }

  $effect(() => {
    // Track only the URL: re-fetch when ?lat/?lon change via client nav.
    const parsed = parseCoords();
    const requestId = ++weatherRequestId;
    let cancelled = false;

    if (!parsed.ok) {
      clearLocationState();
      geolocationError = parsed.reason;
      isLoading = false;
      return;
    }

    const { latitude, longitude } = parsed;
    // A new valid load replaces the previous location: clear stale
    // forecast/alerts and any prior error so old data never persists
    // beside the loading indicator, and clear the error up front so a
    // prior failure can't stick as the heading after success.
    clearLocationState();
    geolocationError = null;
    isLoading = true;

    processWeather(latitude, longitude, requestId).catch((error) => {
      if (cancelled || !isCurrentRequest(requestId)) return;
      console.error("Error processing weather data:", error);
      // Offline-first: fall back to the last cached forecast for this tile.
      const cached = loadCached(latitude, longitude);
      if (cached) {
        geolocationError = null;
        isLoading = false;
        return;
      }
      if (error instanceof Error) {
        if (error.name === "TimeoutError") {
          geolocationError =
            "The weather service took too long to respond. Please try again.";
        } else if (error.message.includes("HTTP error")) {
          geolocationError =
            "Unable to fetch weather data. The service may be temporarily unavailable.";
        } else if (
          error.message.includes("NetworkError") ||
          error.message.includes("Failed to fetch")
        ) {
          geolocationError =
            "Network error. Please check your internet connection and try again.";
        } else {
          geolocationError = `Error: ${error.message}`;
        }
      } else {
        geolocationError = "Failed to process weather data. Please try again.";
      }
      isLoading = false;
    });

    return () => {
      cancelled = true;
    };
  });
</script>

<svelte:head>
  <title>{locationDisplay} – Simple Weather</title>
  <meta
    name="description"
    content="Hourly, 7-day, radar, and alerts for {locationDisplay} from the US National Weather Service."
  />
</svelte:head>

<svelte:boundary>
  <div class="shell">
    <div class="my-3 flex flex-wrap items-center gap-2">
      <a href="/" class="font-semibold no-underline">← New search</a>
      <span class="flex-1"></span>
      <button
        type="button"
        class="btn"
        onclick={refreshForecast}
        disabled={isLoading}
        aria-label="Refresh forecast"
      >
        ↻ Refresh
      </button>
    </div>

    <h1>
      {locationDisplay}
    </h1>

    {#if mapCoords}
      <p class="meta">
        {mapCoords.lat.toFixed(4)}, {mapCoords.lon.toFixed(4)}
        {#if fetchedAt}
          • Updated {formatIso(fetchedAt)}
        {/if}
        {#if isOffline}
          • Offline — showing cached forecast
        {/if}
      </p>
    {/if}

    {#if geolocationError}
      <div class="px-5 py-5 text-center" role="alert">
        <p class="err">{geolocationError}</p>
        <button
          type="button"
          class="btn mt-3"
          onclick={refreshForecast}
          disabled={isLoading}
        >
          Try again
        </button>
      </div>
    {/if}

    {#if showLoading}
      <div role="status">
        <span class="sr-only">Fetching weather data</span>
        <div
          class="my-4 h-36 animate-pulse rounded-lg bg-zinc-200 motion-reduce:animate-none dark:bg-zinc-800"
        ></div>
        <div
          class="my-2.5 h-14 animate-pulse rounded-lg bg-zinc-200 motion-reduce:animate-none dark:bg-zinc-800"
        ></div>
        <div
          class="my-2.5 h-14 animate-pulse rounded-lg bg-zinc-200 motion-reduce:animate-none dark:bg-zinc-800"
        ></div>
        <div
          class="my-2.5 h-14 animate-pulse rounded-lg bg-zinc-200 motion-reduce:animate-none dark:bg-zinc-800"
        ></div>
      </div>
    {/if}

    {#if currentHero}
      <ForecastHero hero={currentHero} sunEvent={nextSunEvent} />
    {/if}

    <div id="alerts">
      <AlertsList {alerts} formatTime={formatIso} />
    </div>
    {#if mapCoords}
      <AlertsSubscribe lat={mapCoords.lat} lon={mapCoords.lon} />
    {/if}

    {#if chartReady}
      <HourlyChart data={hourlyChartData} formatTime={formatIso} />
    {/if}

    <div id="grid">
      {#if forecast.properties?.periods}
        <h2>7-day forecast</h2>
        <div class="my-4 grid gap-2.5 md:grid-cols-2">
          {#each forecast.properties.periods as period (period.startTime)}
            <article
              class="m-0 rounded-lg border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div>
                <span class="flex flex-wrap items-baseline gap-2">
                  <span aria-hidden="true">
                    {mapWeatherToEmoji(period.shortForecast)}
                  </span>
                  <span class="font-bold">{period.name}</span>
                  <span
                    class="font-bold {period.isDaytime
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-sky-600 dark:text-sky-400'}"
                  >
                    {period.temperature}°{period.temperatureUnit}
                  </span>
                </span>
                <p class="mt-1 mb-2">{period.shortForecast}</p>
                <ul class="m-0 flex list-none flex-wrap gap-1.5 p-0">
                  <li class="chip">Wind {period.windSpeed}</li>
                  {#if period.probabilityOfPrecipitation}
                    <li class="chip">
                      Precip {period.probabilityOfPrecipitation.value ?? 0}%
                    </li>
                  {/if}
                  {#if period.relativeHumidity?.value != null}
                    <li class="chip">
                      Humidity {period.relativeHumidity.value}%
                    </li>
                  {/if}
                </ul>
              </div>
              <p class="mt-2 text-[0.92rem] whitespace-pre-wrap">
                {period.detailedForecast}
              </p>
            </article>
          {/each}
        </div>
      {/if}
    </div>

    <div class="mt-4">
      {#if mapCoords}
        <RadarMap lat={mapCoords.lat} lon={mapCoords.lon} />
      {/if}
    </div>

    {#if NWSURL || officeId}
      <section aria-labelledby="resources-heading">
        <h2 id="resources-heading">Forecast resources</h2>
        <ul class="m-0 my-4 grid list-none gap-2 p-0">
          {#if officeId}
            <li class="m-0 list-none">
              <details
                class="rounded-lg border border-zinc-200 px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-900"
                bind:this={afdDetailsEl}
                ontoggle={(e) => {
                  afdOpen = (e.currentTarget as HTMLDetailsElement).open;
                }}
              >
                <summary class="cursor-pointer font-semibold">
                  Area Forecast Discussion
                </summary>
                <div class="pt-2">
                  {#if afdLoading}
                    <p role="status">Loading discussion…</p>
                  {:else if afdError}
                    <p class="err" role="alert">{afdError}</p>
                    <button
                      type="button"
                      class="btn mt-2"
                      onclick={() => void loadAfd(true)}
                    >
                      Try again
                    </button>
                  {:else if afd?.productText}
                    {#if afd.issuanceTime}
                      <p class="meta">
                        Issued {formatIso(afd.issuanceTime)}
                      </p>
                    {/if}
                    {#if afdBlocks.length > 0}
                      {#each afdBlocks as block, i (i)}
                        {#if block.kind === "hr"}
                          <hr
                            class="my-3.5 border-zinc-200 dark:border-zinc-700"
                          />
                        {:else if block.kind === "heading"}
                          <h3 class="mt-3.5 mb-1.5 text-base font-semibold">
                            {block.text}
                          </h3>
                        {:else if block.kind === "list"}
                          <ul
                            class="mb-2.5 list-disc space-y-1 pl-5 text-[0.92rem]"
                          >
                            {#each block.items as item, j (j)}
                              <li>{item}</li>
                            {/each}
                          </ul>
                        {:else}
                          <p class="mb-2.5 text-[0.92rem]">{block.text}</p>
                        {/if}
                      {/each}
                    {:else}
                      <pre
                        class="mt-2 text-[0.85rem] break-words whitespace-pre-wrap">{afd.productText.trim()}</pre>
                    {/if}
                  {:else}
                    <p class="meta">
                      Open to fetch the latest discussion from the National
                      Weather Service.
                    </p>
                  {/if}
                </div>
              </details>
            </li>
            {#if briefingUrl}
              <li class="m-0 list-none">
                <a
                  class="block rounded-lg border border-zinc-200 px-3.5 py-2.5 font-semibold no-underline dark:border-zinc-800"
                  href={briefingUrl}
                  target="_blank"
                  rel="noopener"
                >
                  Weather Briefing (PDF)
                </a>
              </li>
            {/if}
          {/if}
          {#if NWSURL}
            <li class="m-0 list-none">
              <a
                class="block rounded-lg border border-zinc-200 px-3.5 py-2.5 font-semibold no-underline dark:border-zinc-800"
                href={NWSURL}
              >
                NWS Forecast Page
              </a>
            </li>
          {/if}
        </ul>
      </section>
    {/if}

    <footer class="mt-6 mb-6 text-center">
      <p>
        This forecast is generated from the U.S. National Weather Service's
        <a href="https://www.weather.gov/documentation/services-web-api">
          weather.gov API
        </a>
        using this
        <a href="https://github.com/jquagga/swa">Simple Weather</a> app.
      </p>
    </footer>
  </div>

  {#snippet failed(error, reset)}
    <div class="px-5 py-5 text-center">
      <p class="err">An error occurred: {(error as Error).message}</p>
      <button class="btn mt-3" onclick={reset}>Try Again</button>
    </div>
  {/snippet}
</svelte:boundary>
