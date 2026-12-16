import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // apps/web's pages are covered by Playwright (pnpm e2e); Vitest runs only apps/web/test.
    projects: ["packages/*", "apps/api", "apps/web"],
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
