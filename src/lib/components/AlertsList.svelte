<script lang="ts">
  import { unwrapNwsHardWrap } from "#lib/afd.js";
  import type { WeatherAlert } from "#lib/weather-cache.js";

  let {
    alerts,
    formatTime,
  }: { alerts: WeatherAlert; formatTime: (iso: string) => string } = $props();

  function alertTone(severity: string): string {
    // Legacy cache compat: previous versions stored the CSS class.
    switch (severity) {
      case "Severe":
      case "pico-background-yellow-100":
        return "border-l-yellow-500 bg-yellow-400/20";
      case "Extreme":
      case "pico-background-red-500":
        return "border-l-red-600 bg-red-600/10";
      case "Moderate":
        return "border-l-orange-500 bg-orange-500/15";
      case "Minor":
        return "border-l-brand-600 bg-brand-600/10";
      default:
        return "border-l-zinc-400";
    }
  }

  function alertSeverityLabel(severity: string): string {
    switch (severity) {
      case "pico-background-yellow-100":
        return "Severe";
      case "pico-background-red-500":
        return "Extreme";
      case "Extreme":
      case "Severe":
      case "Moderate":
      case "Minor":
      case "Unknown":
        return severity;
      default:
        return severity || "Unknown";
    }
  }

  function formatAlertText(text: string | undefined | null): string {
    if (!text) return "";
    return unwrapNwsHardWrap(text);
  }
</script>

{#if alerts.features?.length}
  <h2>Active alerts ({alerts.features.length})</h2>
  {#each alerts.features as alert (alert.properties.id + "-" + (alert.properties.effective || ""))}
    <details
      class="mb-2.5 overflow-hidden rounded-lg border border-l-4 border-zinc-200 dark:border-zinc-800 {alertTone(
        alert.properties.severity,
      )}"
    >
      <summary
        class="alert-warn cursor-pointer list-none px-3 py-2.5 font-bold [&::-webkit-details-marker]:hidden"
      >
        {alert.properties.event}
        <span class="ml-2 text-xs font-normal opacity-85">
          {alertSeverityLabel(alert.properties.severity)}
        </span>
      </summary>
      <div class="px-3 pb-3">
        {#if alert.properties.effective}
          <p class="meta">
            Effective {formatTime(alert.properties.effective)}
          </p>
        {/if}
        <p class="mb-2.5 whitespace-pre-wrap">
          {formatAlertText(alert.properties.description)}
        </p>
        {#if alert.properties.instruction}
          <p class="mb-0 whitespace-pre-wrap">
            <strong>What to do:</strong>
            {formatAlertText(alert.properties.instruction)}
          </p>
        {/if}
      </div>
    </details>
  {/each}
{/if}
