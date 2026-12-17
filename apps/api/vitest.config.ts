import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "@coachpotato/api",
    // API tests build a real app on a real SQLite file; shared CI runners are several times
    // slower than a laptop. Slowness stays visible through scripts/slow-tests-reporter.ts.
    testTimeout: 15_000,
    setupFiles: ["./test/setup.ts"],
    globalSetup: ["./test/global-setup.ts"],
  },
});
