import { defineConfig } from "vite-plus";

export default defineConfig({
  resolve: {
    // Mirror the `#lib` package-imports alias so tests resolve the same
    // specifiers the app code uses (e.g. `#lib/zfp/index.js`).
    alias: {
      "#lib": new URL("./src/lib", import.meta.url).pathname,
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/lib/**/*.ts", "src/routes/**/*.ts"],
      // Baselined against current coverage (80.4/77.2/77.8/83.1) — tighten
      // these upward as the suite grows; never lower them.
      thresholds: {
        statements: 75,
        branches: 72,
        functions: 72,
        lines: 78,
      },
      exclude: [
        "**/*.test.ts",
        "src/lib/paraglide/**",
        "src/worker-configuration.d.ts",
        "src/service-worker.ts",
      ],
    },
  },
});
