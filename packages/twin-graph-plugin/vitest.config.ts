import { defineConfig } from "vitest/config";

// Node-environment tests for the pure twin-context helpers (no DOM, no server
// deps). Run standalone: `npx vitest run --config packages/twin-graph-plugin/vitest.config.ts`.
export default defineConfig({
  test: {
    name: "twin-graph-plugin",
    environment: "node",
    include: ["src/**/__tests__/**/*.test.ts"],
  },
});
