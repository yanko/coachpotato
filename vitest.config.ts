import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // apps/web is covered by Playwright (pnpm e2e), not Vitest.
    projects: ["packages/*", "apps/api"],
    coverage: {
      provider: "v8",
      include: ["packages/core/src/**/*.ts"],
      exclude: ["**/index.ts"],
      reporter: ["text", "html"],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90,
      },
    },
  },
});
