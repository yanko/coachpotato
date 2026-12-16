import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests for the web app's pure modules (the glossary). Pages and charts are covered by
// Playwright (`pnpm e2e`), whose specs in e2e/ must not be picked up here.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    name: "@coachpotato/web",
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
