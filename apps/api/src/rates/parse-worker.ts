/**
 * Runs in a worker thread (sandbox.ts): reads the fetched page and applies the template. A
 * template's regexes are written by an admin, so one that backtracks badly can only stall this
 * thread, which the server stops after its time limit.
 */
import { parentPort, workerData } from "node:worker_threads";
import { parseWithTemplate, type RateTemplate } from "@coachpotato/core";
import { locate } from "./locate.ts";

const { template, contentType, body } = workerData as {
  template: RateTemplate;
  contentType: string;
  body: Uint8Array;
};
const doc = await locate(template, contentType, Buffer.from(body));
parentPort?.postMessage("error" in doc ? doc : { result: parseWithTemplate(template, doc) });
