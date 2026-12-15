<script lang="ts">
  import type { Map as MapLibreMap, Marker } from "maplibre-gl";
  import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

  let { lat, lon }: { lat: number; lon: number } = $props();

  let showRadar = $state(true);
  let showWatchWarn = $state(true);
  let mapReady = $state(false);
  let mapError: string | null = $state(null);
  let mapInstanceRef: MapLibreMap | null = null;
  let maplibreglModule: typeof import("maplibre-gl") | null = null;
  // Monotonic identity for map attachments. A location change remounts the
  // map via {#key mapKey} while an older init may still be pending; the
  // stale attachment must never write shared map state or clear the new
  // map's ref.
  let mapAttachmentSeq = 0;

  let mapKey = $derived(`${lat.toFixed(4)},${lon.toFixed(4)}`);

  async function getMapLibreModule(): Promise<typeof import("maplibre-gl")> {
    if (!maplibreglModule) {
      await import("maplibre-gl/dist/maplibre-gl.css");
      const module = await import("maplibre-gl");
      module.setWorkerUrl(workerUrl);
      maplibreglModule = module;
    }

    const maplibre = maplibreglModule;
    if (!maplibre) {
      throw new Error("maplibre-gl module failed to load");
    }

    return maplibre;
  }

  function mapAttachment(container: HTMLElement) {
    const latitude = lat;
    const longitude = lon;
    const attachmentId = ++mapAttachmentSeq;
    let loaded = false;
    function isCurrentAttachment(): boolean {
      return !destroyed && attachmentId === mapAttachmentSeq;
    }
    let mapInstance: MapLibreMap | null = null;
    let markerInstance: Marker | null = null;
    let destroyed = false;
    let observer: IntersectionObserver | null = null;
    let refreshTimer: ReturnType<typeof setInterval> | null = null;
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");

    // NWS radar tiles update every ~5 min; bust the tile cache on the same
    // cadence so the map never sits on a stale sweep.
    const RADAR_REFRESH_MS = 5 * 60 * 1000;
    const RADAR_BASE =
      "https://mapservices.weather.noaa.gov/eventdriven/services/radar/radar_base_reflectivity/MapServer/WMSServer?bbox={bbox-epsg-3857}&format=image/png&service=WMS&version=1.1.1&request=GetMap&srs=EPSG:3857&transparent=true&styles=default&width=256&height=256&layers=1";
    const WATCH_WARN_BASE =
      "https://mapservices.weather.noaa.gov/eventdriven/services/WWA/watch_warn_adv/MapServer/WMSServer?bbox={bbox-epsg-3857}&format=image/png&service=WMS&version=1.1.1&request=GetMap&srs=EPSG:3857&transparent=true&styles=default&width=256&height=256&layers=1";

    function wmsTiles(base: string): [string] {
      return [`${base}&_ts=${Math.floor(Date.now() / RADAR_REFRESH_MS)}`];
    }

    function getStyle() {
      return mediaQuery.matches
        ? "https://tiles.openfreemap.org/styles/dark"
        : "https://tiles.openfreemap.org/styles/positron";
    }

    // setStyle() drops all custom sources/layers, so (re-)adding must be
    // idempotent and run after every style load, not just the first one.
    function ensureNwsOverlays(): void {
      const map = mapInstance;
      if (!map || destroyed || !map.isStyleLoaded()) return;
      if (!map.getSource("nws_radar")) {
        map.addSource("nws_radar", {
          type: "raster",
          tiles: wmsTiles(RADAR_BASE),
          tileSize: 256,
          maxzoom: 12,
          attribution: "NOAA NWS radar",
        });
      }
      if (!map.getSource("nws_watch_warn")) {
        map.addSource("nws_watch_warn", {
          type: "raster",
          tiles: wmsTiles(WATCH_WARN_BASE),
          tileSize: 256,
          maxzoom: 12,
          attribution: "NOAA NWS alerts",
        });
      }
      if (!map.getLayer("nws_radar")) {
        map.addLayer({
          id: "nws_radar",
          type: "raster",
          source: "nws_radar",
          paint: {
            "raster-opacity": 0.85,
            "raster-fade-duration": 0,
          },
        });
      }
      if (!map.getLayer("nws_watch_warn")) {
        map.addLayer({
          id: "nws_watch_warn",
          type: "raster",
          source: "nws_watch_warn",
          paint: {
            "raster-opacity": 0.9,
            "raster-fade-duration": 0,
          },
        });
      }
      applyOverlayVisibility();
    }

    function applyOverlayVisibility(): void {
      const map = mapInstance;
      if (!map || destroyed) return;
      try {
        if (map.getLayer("nws_radar")) {
          map.setLayoutProperty(
            "nws_radar",
            "visibility",
            showRadar ? "visible" : "none",
          );
        }
        if (map.getLayer("nws_watch_warn")) {
          map.setLayoutProperty(
            "nws_watch_warn",
            "visibility",
            showWatchWarn ? "visible" : "none",
          );
        }
      } catch (e) {
        console.warn("Overlay toggle failed:", e);
      }
    }

    function refreshRadarTiles(): void {
      const map = mapInstance;
      if (!map || destroyed) return;
      try {
        for (const [id, base] of [
          ["nws_radar", RADAR_BASE],
          ["nws_watch_warn", WATCH_WARN_BASE],
        ] as const) {
          const source = map.getSource(id);
          if (
            source &&
            typeof (source as { setTiles?: unknown }).setTiles === "function"
          ) {
            (source as unknown as { setTiles: (t: string[]) => void }).setTiles(
              wmsTiles(base),
            );
          }
        }
      } catch (e) {
        console.warn("Radar refresh failed:", e);
      }
    }

    function handleStyleChange() {
      if (mapInstance && !destroyed) {
        mapInstance.setStyle(getStyle());
        // ensureNwsOverlays runs again on the resulting styledata event.
      }
    }

    async function initMap() {
      try {
        const maplibregl = await getMapLibreModule();
        if (!isCurrentAttachment()) return;

        mapInstance = new maplibregl.Map({
          container,
          style: getStyle(),
          center: [longitude, latitude],
          zoom: 7,
          minZoom: 3,
          maxZoom: 12,
          // 2D radar: no pitch/rotate keeps rendering cheap and north-up.
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
          // Embedded in a scrollable page: require ctrl/cmd-scroll or
          // two-finger drag so normal scrolling still works, with zoom
          // buttons as the discoverable alternative.
          cooperativeGestures: true,
          attributionControl: { compact: true },
          fadeDuration: 0,
          crossSourceCollisions: false,
          renderWorldCopies: false,
        });

        markerInstance = new maplibregl.Marker({ color: "#017FC0" })
          .setLngLat([longitude, latitude])
          .addTo(mapInstance);

        mapInstance.addControl(
          new maplibregl.NavigationControl({ visualizePitch: false }),
          "top-right",
        );

        mapInstance.on("load", () => {
          if (!isCurrentAttachment()) return;
          loaded = true;
          ensureNwsOverlays();
          mapReady = true;
          mapInstanceRef = mapInstance;
        });
        // Fires after every setStyle() (e.g. dark-mode toggle).
        mapInstance.on("styledata", ensureNwsOverlays);
        mapInstance.on("error", (e) => {
          console.warn("Map error:", e.error ?? e);
          // Surface failures that happen before first load (bad style URL,
          // blocked tiles) instead of leaving the loading placeholder up.
          // Post-load tile errors stay log-only so transient blips don't
          // wipe out a working map.
          if (isCurrentAttachment() && !loaded) {
            mapError =
              "Radar map failed to load. Your forecast above is still current.";
          }
        });
        mapInstanceRef = mapInstance;

        refreshTimer = setInterval(refreshRadarTiles, RADAR_REFRESH_MS);
      } catch (e) {
        if (!isCurrentAttachment()) return;
        console.error(e);
        mapError =
          "Radar map failed to load. Your forecast above is still current.";
      }
    }

    mediaQuery.addEventListener("change", handleStyleChange);

    // Defer the ~800KB map stack until the user scrolls near it.
    if ("IntersectionObserver" in window) {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            observer?.disconnect();
            observer = null;
            void initMap();
          }
        },
        { rootMargin: "400px" },
      );
      observer.observe(container);
    } else {
      void initMap();
    }

    return () => {
      destroyed = true;
      observer?.disconnect();
      mediaQuery.removeEventListener("change", handleStyleChange);
      if (refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = null;
      }
      markerInstance?.remove();
      markerInstance = null;
      const ownMap = mapInstance;
      if (mapInstance) {
        mapInstance.remove();
        mapInstance = null;
      }
      // Only clear the shared ref if it still points at this attachment's
      // map; a remounted attachment may have already stored its own.
      if (mapInstanceRef === ownMap) {
        mapInstanceRef = null;
      }
    };
  }

  function toggleOverlay(id: "nws_radar" | "nws_watch_warn", visible: boolean) {
    const map = mapInstanceRef;
    if (!map) return;
    try {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
      }
    } catch (e) {
      console.warn("Overlay toggle failed:", e);
    }
  }

  $effect(() => {
    toggleOverlay("nws_radar", showRadar);
  });
  $effect(() => {
    toggleOverlay("nws_watch_warn", showWatchWarn);
  });
</script>

<h2>Radar</h2>
<div class="my-2 flex flex-wrap gap-x-4 gap-y-2 text-sm">
  <label class="m-0 flex cursor-pointer items-center gap-1.5">
    <input
      type="checkbox"
      class="accent-brand-700 size-4"
      bind:checked={showRadar}
    />
    Radar
  </label>
  <label class="m-0 flex cursor-pointer items-center gap-1.5">
    <input
      type="checkbox"
      class="accent-brand-700 size-4"
      bind:checked={showWatchWarn}
    />
    Watches &amp; warnings
  </label>
</div>
{#key mapKey}
  <div
    id="map"
    role="region"
    aria-label="Weather radar map"
    class="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800"
    {@attach mapAttachment}
  >
    {#if mapError}
      <div
        class="absolute inset-0 flex items-center justify-center bg-zinc-100 p-4 text-center dark:bg-zinc-800"
        role="alert"
      >
        {mapError}
      </div>
    {:else if !mapReady}
      <div
        class="absolute inset-0 flex items-center justify-center bg-zinc-100 p-4 text-center dark:bg-zinc-800"
        aria-hidden="true"
      >
        Loading radar map…
      </div>
    {/if}
  </div>
{/key}
<ul
  class="m-0 mt-1.5 flex list-none flex-wrap gap-3 p-0 text-[0.85rem]"
  aria-label="Map legend"
>
  <li class="m-0 list-none">
    <span
      class="mr-1.5 inline-block h-[0.7em] w-[1.6em] rounded-sm border border-sky-700 bg-sky-600/70 align-middle"
    ></span>Radar reflectivity
  </li>
  <li class="m-0 list-none">
    <span
      class="mr-1.5 inline-block h-[0.7em] w-[1.6em] rounded-sm border border-red-600 bg-red-600/55 align-middle"
    ></span>Watch / warning
  </li>
  <li class="m-0 list-none">
    <span
      class="mr-1.5 inline-block size-[0.7em] rounded-full bg-sky-600 align-middle"
    ></span>Your location
  </li>
</ul>
<p class="meta mt-1.5">
  Radar: NOAA NWS, refreshes about every 5 minutes. Scroll with two fingers or
  Ctrl+scroll; use +/− buttons to zoom.
</p>
