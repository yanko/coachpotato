/**
 * Vitest reporter: lists slow tests as warnings so slowness stays visible even though the API
 * project allows 15 s per test. Threshold: 2 s locally, 8 s on CI (shared runners are slower).
 * On GitHub Actions each slow test is also a `::warning` annotation and a row in the job summary.
 */
import { appendFileSync } from "node:fs";
import type { Reporter, TestCase } from "vitest/node";

const CI = !!process.env.CI;
const LIMIT_MS = CI ? 8_000 : 2_000;

export default class SlowTestsReporter implements Reporter {
  private slow: { name: string; file: string; ms: number }[] = [];

  onTestCaseResult(test: TestCase) {
    const ms = test.diagnostic()?.duration ?? 0;
    if (ms > LIMIT_MS)
      this.slow.push({ name: test.fullName, file: test.module.moduleId, ms: Math.round(ms) });
  }

  onTestRunEnd() {
    if (!this.slow.length) return;
    const rows = this.slow.sort((a, b) => b.ms - a.ms);
    const root = `${process.cwd()}/`;
    const rel = (f: string) => (f.startsWith(root) ? f.slice(root.length) : f);
    console.warn(`\n⚠ ${rows.length} test(s) took longer than ${LIMIT_MS / 1000} s:`);
    for (const r of rows)
      console.warn(`  ${(r.ms / 1000).toFixed(1)} s  ${rel(r.file)} > ${r.name}`);
    if (process.env.GITHUB_ACTIONS) {
      for (const r of rows)
        console.log(
          `::warning file=${rel(r.file)},title=Slow test::${r.name} took ${(r.ms / 1000).toFixed(1)} s`,
        );
      const summary = process.env.GITHUB_STEP_SUMMARY;
      if (summary)
        appendFileSync(
          summary,
          [
            `### ⚠ Slow tests (> ${LIMIT_MS / 1000} s)`,
            "",
            "| Time | Test |",
            "|---:|---|",
            ...rows.map(
              (r) =>
                `| ${(r.ms / 1000).toFixed(1)} s | \`${rel(r.file)}\` > ${r.name.replaceAll("|", "\\|")} |`,
            ),
            "",
          ].join("\n"),
        );
    }
  }
}
