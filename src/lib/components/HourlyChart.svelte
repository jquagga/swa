<script lang="ts">
  import { buildChartConfig } from "#lib/chart-config.js";
  import { ensureChartLib } from "#lib/chart-loader.js";
  import type { ChartData } from "#lib/grid.js";
  import type { Chart as ChartInstance } from "chart.js";

  let {
    data,
    formatTime,
  }: { data: ChartData; formatTime: (iso: string) => string } = $props();

  let hourlyHigh = $derived(
    data.tempValues.length > 0 ? Math.max(...data.tempValues) : null,
  );
  let hourlyLow = $derived(
    data.tempValues.length > 0 ? Math.min(...data.tempValues) : null,
  );

  function chartAttachment(canvas: HTMLCanvasElement) {
    let instance: ChartInstance | null = null;
    let destroyed = false;

    async function init() {
      try {
        const lib = await ensureChartLib();
        if (destroyed) return;
        instance = new lib.Chart(canvas, buildChartConfig(data, formatTime));
      } catch (e) {
        console.error(e);
      }
    }

    void init();

    $effect(() => {
      // Read data and formatTime unconditionally so this effect subscribes
      // to both even on runs before `instance` exists; otherwise late
      // forecast updates (or a location whose zone resolves after /points)
      // would leave the chart stale. The dataset list is dynamic (heat
      // index / wind chill appear only when NWS provides them), so sync
      // the full config each run.
      const chartData = data;
      const format = formatTime;
      if (instance) {
        const next = buildChartConfig(chartData, format);
        instance.data.labels = next.data.labels;
        instance.data.datasets = next.data.datasets;
        instance.update("none");
      }
    });

    return () => {
      destroyed = true;
      instance?.destroy();
      instance = null;
    };
  }
</script>

<section aria-labelledby="hourly-heading">
  <h2 id="hourly-heading">Next 24 hours</h2>
  <figure class="m-0 mt-5">
    <div class="h-[260px] md:h-[340px]">
      <!-- The chart is a visual duplicate of the data table below. -->
      <canvas id="myChart" aria-hidden="true" {@attach chartAttachment}
      ></canvas>
    </div>
    {#if hourlyHigh !== null && hourlyLow !== null}
      <figcaption class="meta mt-1.5">
        High {hourlyHigh}° • Low {hourlyLow}° • Bars show chance of
        precipitation (right axis).
      </figcaption>
    {/if}
  </figure>
  <details>
    <summary class="cursor-pointer text-sm">
      Hourly data table (accessible alternative)
    </summary>
    <!-- Scrollable regions must be keyboard reachable (WCAG 2.1.1). -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class="table-wrapper mt-2"
      role="region"
      tabindex="0"
      aria-labelledby="hourly-table-caption"
    >
      <table class="data-table text-[0.85rem]">
        <caption id="hourly-table-caption" class="sr-only">
          Hourly forecast for the next 24 hours
        </caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Temp</th>
            <th scope="col">Heat index</th>
            <th scope="col">Wind chill</th>
            <th scope="col">Precip</th>
          </tr>
        </thead>
        <tbody>
          {#each data.labels as label, i (data.isos[i] ?? label)}
            <tr>
              <th scope="row">
                {formatTime(data.isos[i] ?? label)}
              </th>
              <td>
                <span class="table-cell-label">Temp</span>
                {data.tempValues[i]}°
              </td>
              <td>
                <span class="table-cell-label">Heat index</span>
                {data.heatIndexValues[i] ?? "—"}{data.heatIndexValues[i] != null
                  ? "°"
                  : ""}
              </td>
              <td>
                <span class="table-cell-label">Wind chill</span>
                {data.windChillValues[i] ?? "—"}{data.windChillValues[i] != null
                  ? "°"
                  : ""}
              </td>
              <td>
                <span class="table-cell-label">Precip</span>
                {data.popValues[i]}%
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </details>
</section>
