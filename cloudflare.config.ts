import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "swa",
    compatibilityDate: "2026-05-26",
    compatibilityFlags: ["nodejs_als"],
    workersDev: true,
    previewUrls: true,
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
        persist: true,
        invocationLogs: true,
      },
      traces: {
        enabled: true,
        persist: true,
        headSamplingRate: 1,
      },
    },
  },
});
