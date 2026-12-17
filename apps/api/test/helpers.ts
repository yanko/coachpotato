import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RouteOptions } from "fastify";
import { expect, inject } from "vitest";
import { buildApp } from "../src/app.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { type Db, openDbHandle } from "../src/db/index.ts";
import { type FetchOptions, fixtureFetch } from "../src/rates/fetch.ts";
import { ensureTariffSeeds } from "../src/settings.ts";

export const FIXTURE_DIR = resolve(import.meta.dirname, "../../../tests/fixtures/synthetic");
/** Saved rate-page snapshots (named as `fixtureFetch` looks them up). */
export const RATE_FIXTURES = resolve(import.meta.dirname, "../../../tests/fixtures/rates");
export const SYNTHETIC = FIXTURE_DIR;
export const XLSX = "calculator.synthetic.xlsx";
/** Import order used by the acceptance tests. */
export const FIXTURES = ["HH.CSV", "DD.CSV", "MM.CSV", XLSX] as const;

export const fixture = (name: string) => readFileSync(join(FIXTURE_DIR, name));

export const PASSWORD = "correct horse battery staple";
export const CONTROL_TOKEN = "test-control-token";

/**
 * Temp folders and open apps, by scope: made inside a test ("test", cleaned in afterEach) or in
 * a beforeAll ("file", cleaned in afterAll). `test/setup.ts` runs the cleanup, also when the
 * test failed; `test/global-setup.ts` fails the run if anything is left in the run's folder.
 */
type Scope = "test" | "file";
const owned: Record<Scope, { dirs: string[]; closers: (() => unknown)[] }> = {
  test: { dirs: [], closers: [] },
  file: { dirs: [], closers: [] },
};
const scope = (): Scope => (expect.getState().currentTestName ? "test" : "file");

/** A new folder inside this run's temp root, removed after the test (or file) that made it. */
export function tempDir(prefix = "coachpotato-"): string {
  const dir = mkdtempSync(join(inject("tmpRoot"), prefix));
  owned[scope()].dirs.push(dir);
  return dir;
}

/** Close the apps (and their databases), then delete the folders of one scope. */
export async function cleanupTemp(which: Scope): Promise<void> {
  const o = owned[which];
  const closers = o.closers.splice(0).reverse();
  for (const close of closers) {
    try {
      await close();
    } catch {
      // Already closed (e.g. by the test itself): nothing to do.
    }
  }
  for (const dir of o.dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export function testConfig(over: Partial<Config> = {}): Config {
  return {
    ...loadConfig({}),
    configDir: tempDir(),
    inboxDir: null,
    logLevel: "silent",
    webDist: null,
    ...over,
  };
}

/**
 * A test app. Rate sources are fetched from the saved snapshots, never the network, unless a
 * test passes its own `rateFetch`.
 */
export async function makeApp(
  over: Partial<Config> = {},
  onRoute?: (r: RouteOptions) => void,
  rateFetch: FetchOptions = fixtureFetch(RATE_FIXTURES),
) {
  const config = testConfig(over);
  // A real file in a temp CONFIG_DIR: restore and factory reset replace it.
  const handle = openDbHandle(join(config.configDir, "coachpotato.db"));
  const db: Db = handle.db;
  ensureTariffSeeds(db);
  const app = await buildApp(handle, config, {
    onRoute,
    controlToken: CONTROL_TOKEN,
    logEcho: false,
    rateFetch,
  });
  await app.ready();
  owned[scope()].closers.push(async () => {
    await app.close();
    handle.close();
  });
  return { app, db, config, handle };
}

type App = Awaited<ReturnType<typeof makeApp>>["app"];

export interface Session {
  cookie: string;
  csrf: string;
  headers: Record<string, string>;
}

function sessionFrom(res: {
  cookies: { name: string; value: string }[];
  json: () => { csrfToken: string };
}): Session {
  const c = res.cookies.find((x) => x.name === "coachpotato_session");
  if (!c) throw new Error("no session cookie");
  const cookie = `coachpotato_session=${c.value}`;
  const csrf = res.json().csrfToken;
  return { cookie, csrf, headers: { cookie, "x-csrf-token": csrf } };
}

export async function setupAdmin(app: App, username = "admin"): Promise<Session> {
  const res = await app.inject({
    method: "POST",
    url: "/api/setup",
    payload: { username, password: PASSWORD },
  });
  if (res.statusCode !== 201) throw new Error(`setup failed: ${res.statusCode} ${res.body}`);
  return sessionFrom(res);
}

export async function login(app: App, username = "admin", password = PASSWORD): Promise<Session> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password },
  });
  if (res.statusCode !== 200) throw new Error(`login failed: ${res.statusCode} ${res.body}`);
  return sessionFrom(res);
}

/** A multipart/form-data body with one part per file. */
export function multipart(files: { name: string; bytes: Uint8Array }[]) {
  const boundary = `----coachpotato${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const f of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${f.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
      Buffer.from(f.bytes),
      Buffer.from("\r\n"),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

export async function upload(
  app: App,
  s: Session,
  files: { name: string; bytes: Uint8Array }[],
  query = "dryRun=false",
) {
  const mp = multipart(files);
  return app.inject({
    method: "POST",
    url: `/api/imports?${query}`,
    payload: mp.payload,
    headers: { ...mp.headers, ...s.headers },
  });
}

export function auditRowsFor(db: Db, requestId: string) {
  return db.$client
    .prepare(
      "SELECT action, status_code, actor_type FROM audit_log WHERE request_id = ? ORDER BY id",
    )
    .all(requestId) as { action: string; status_code: number | null; actor_type: string }[];
}
