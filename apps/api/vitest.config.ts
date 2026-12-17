import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "@coachpotato/api",
    setupFiles: ["./test/setup.ts"],
    globalSetup: ["./test/global-setup.ts"],
  },
});
