import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // No test talks to AWS. These keep Powertools quiet and local.
    env: {
      AWS_REGION: "ap-south-1",
      POWERTOOLS_SERVICE_NAME: "fogmode-engine-test",
      POWERTOOLS_METRICS_NAMESPACE: "FogModeTest",
      POWERTOOLS_TRACE_ENABLED: "false",
      POWERTOOLS_DEV: "true",
    },
  },
});
