/**
 * One temp root per run: tests make their folders inside it (helpers `tempDir`), and each test
 * removes its own. At the end the root must be empty and nothing new of ours may sit directly
 * in the system temp folder; otherwise the run fails, naming what was left. Real-data tests
 * (`pnpm test:real`) copy real files into these folders, so a leak is a copy of real data.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    tmpRoot: string;
  }
}

/** Names this repo's code or tests could create in the system temp folder. */
const OURS = /^(coachpotato-|wattson-|logs-)|\.db(-wal|-shm)?$/;
/** Other tools that clean up after themselves (e2e server, OPS-6) and other runs' roots. */
const OTHERS = /^coachpotato-(e2e|ops6|test-run)-/;

export default function setup(project: TestProject) {
  const base = tmpdir();
  const before = new Set(readdirSync(base));
  const root = mkdtempSync(join(base, "coachpotato-test-run-"));
  project.provide("tmpRoot", root);
  return () => {
    const left = readdirSync(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    const stray = readdirSync(base).filter(
      (n) => !before.has(n) && OURS.test(n) && !OTHERS.test(n),
    );
    if (left.length || stray.length)
      throw new Error(
        `Tests left temp files behind (now removed from the run folder): ${[...left, ...stray.map((n) => join(base, n))].join(", ")}`,
      );
  };
}
