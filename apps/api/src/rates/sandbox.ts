/**
 * SPEC §4.15 RS-2: a template is data, but its patterns are regexes an admin typed or pasted.
 * Reading the page runs in a worker thread with a time and memory limit, so a pattern that
 * backtracks for ever fails that one run instead of stalling the server.
 */
import { Worker } from "node:worker_threads";
import type { ParseResult, RateTemplate } from "@coachpotato/core";

export const PARSE_TIMEOUT_MS = 10_000;

export function parseInWorker(
  template: RateTemplate,
  contentType: string,
  body: Uint8Array,
  timeoutMs = PARSE_TIMEOUT_MS,
): Promise<{ error: string } | { result: ParseResult }> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./parse-worker.ts", import.meta.url), {
      workerData: { template, contentType, body },
      execArgv: [], // the parser needs no flags of the parent's
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    let done = false;
    const finish = (r: { error: string } | { result: ParseResult }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(r);
    };
    const timer = setTimeout(
      () =>
        finish({
          error: `reading the page took over ${timeoutMs / 1000} s and was stopped: a pattern in the template is probably too slow`,
        }),
      timeoutMs,
    );
    worker.once("message", (m: { error: string } | { result: ParseResult }) => finish(m));
    worker.once("error", (e: Error) => finish({ error: `the parser failed: ${e.message}` }));
    worker.once("exit", (code) => finish({ error: `the parser stopped (exit ${code})` }));
  });
}
