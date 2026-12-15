import type * as ChartJS from "chart.js";

// Chart.js is lazy-loaded on first chart render so the initial JS of the
// weather pages stays small — a static import would defeat the split, so
// the runtime import below is intentional. The module (and its controller
// registration) is shared app-wide: both weather pages use the same
// tree-shaken build.
let chartLib: typeof ChartJS | null = null;

export async function ensureChartLib(): Promise<typeof ChartJS> {
  if (!chartLib) {
    const mod = await import("chart.js");
    mod.Chart.register(
      mod.LineController,
      mod.LineElement,
      mod.BarController,
      mod.BarElement,
      mod.PointElement,
      mod.LinearScale,
      mod.CategoryScale,
      mod.Tooltip,
      mod.Legend,
      mod.Filler,
    );
    chartLib = mod;
  }
  return chartLib;
}
