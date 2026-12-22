/**
 * GET /api/about: build metadata, the open-source components (one source with
 * THIRD_PARTY_NOTICES.md) and the admin-only, allow-listed runtime block.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildInfo } from "../src/about/index.ts";
import { APP_VERSION } from "../src/version.ts";
import { login, makeApp, PASSWORD, type Session, setupAdmin, tempDir } from "./helpers.ts";

const ROOT = join(import.meta.dirname, "../../..");
let app: Awaited<ReturnType<typeof makeApp>>["app"];
let admin: Session;
let viewer: Session;
let editor: Session;

async function invite(username: string, role: "viewer" | "editor") {
  const inv = await app.inject({
    method: "POST",
    url: "/api/invites",
    headers: admin.headers,
    payload: { username, role },
  });
  expect(inv.statusCode, inv.body).toBe(201);
  const acc = await app.inject({
    method: "POST",
    url: "/api/auth/invite/accept",
    payload: { token: inv.json().token, password: PASSWORD },
  });
  expect(acc.statusCode, acc.body).toBe(201);
  return login(app, username);
}

const about = async (s?: Session) =>
  app.inject({ url: "/api/about", headers: s ? { cookie: s.cookie } : {} });

beforeAll(async () => {
  ({ app } = await makeApp({ inboxDir: tempDir(), backupCopyDir: tempDir() }));
  admin = await setupAdmin(app);
  viewer = await invite("viewer1", "viewer");
  editor = await invite("editor1", "editor");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/about", () => {
  it("answers signed-in users only", async () => {
    expect((await about()).statusCode).toBe(401);
    expect((await about(viewer)).statusCode).toBe(200);
  });

  it("describes the app for every role", async () => {
    const a = (await about(viewer)).json();
    expect(a.app).toEqual({
      name: "Coach Potato",
      version: APP_VERSION,
      dev: true,
      commit: null,
      commitUrl: null,
      buildDate: null,
      releaseNotesUrl: "https://github.com/yanko/coachpotato/releases",
      repoUrl: "https://github.com/yanko/coachpotato",
      licence: "MIT",
      copyright: expect.stringMatching(/^Copyright \(c\) \d{4} /),
      credit: "Built with Claude (Anthropic).",
    });
    expect(readFileSync(join(ROOT, "LICENSE"), "utf8")).toContain(a.app.copyright);
    expect(readFileSync(join(ROOT, "README.md"), "utf8")).toContain(a.app.credit);
  });

  it("reports the build it was given (image build args)", async () => {
    const sha = "f169f2979c22c1326aa08412ce55ac450efd185a";
    vi.stubEnv("APP_VERSION", "9.8.7");
    vi.stubEnv("GIT_COMMIT", sha.toUpperCase());
    vi.stubEnv("BUILD_DATE", "2026-12-21T10:11:12Z");
    const a = (await about(viewer)).json().app;
    expect(a).toMatchObject({
      version: "9.8.7",
      dev: false,
      commit: sha,
      commitUrl: `https://github.com/yanko/coachpotato/commit/${sha}`,
      buildDate: "2026-12-21T10:11:12Z",
      releaseNotesUrl: "https://github.com/yanko/coachpotato/releases/tag/v9.8.7",
    });
  });

  it("falls back to a dev build for the Dockerfile defaults and junk values", () => {
    expect(buildInfo({ APP_VERSION: "dev", GIT_COMMIT: "unknown", BUILD_DATE: "unknown" })).toEqual(
      { version: APP_VERSION, commit: null, date: null, dev: true },
    );
    expect(buildInfo({ APP_VERSION: "1.2", GIT_COMMIT: "not-a-sha", BUILD_DATE: "today" })).toEqual(
      { version: APP_VERSION, commit: null, date: null, dev: true },
    );
    expect(buildInfo({ APP_VERSION: "1.2.3-rc.1", GIT_COMMIT: "abc1234" }).commit).toBe("abc1234");
  });

  it("gives viewers and editors no runtime or environment block", async () => {
    for (const s of [viewer, editor]) {
      const a = (await about(s)).json();
      expect(Object.keys(a).sort()).toEqual(["app", "components"]);
      expect(JSON.stringify(a)).not.toMatch(/configDir|uptimeSeconds|"puid"|inboxWritable/);
    }
  });

  it("gives admins exactly the allow-listed runtime fields", async () => {
    vi.stubEnv("HOST_OS", "Unraid");
    vi.stubEnv("HOST_HOSTNAME", "tower");
    vi.stubEnv("HOST_CONTAINERNAME", "coachpotato");
    vi.stubEnv("PUID", "99");
    vi.stubEnv("PGID", "100");
    vi.stubEnv("UMASK", "022");
    vi.stubEnv("TZ", "America/Toronto");
    const r = (await about(admin)).json().runtime;
    expect(Object.keys(r).sort()).toEqual(
      [
        "container",
        "database",
        "node",
        "os",
        "platform",
        "serverTime",
        "timeZone",
        "uptimeSeconds",
      ].sort(),
    );
    expect(Object.keys(r.database).sort()).toEqual(
      [
        "backupCopy",
        "configDir",
        "inboxDir",
        "inboxWritable",
        "latestMigration",
        "migrations",
        "sizeBytes",
        "sqlite",
      ].sort(),
    );
    expect(Object.keys(r.container).sort()).toEqual(
      [
        "containerName",
        "hostName",
        "hostOs",
        "kind",
        "logLevel",
        "pgid",
        "port",
        "puid",
        "runningAs",
        "trustProxy",
        "umask",
        "uploadMaxMb",
      ].sort(),
    );
    expect(r).toMatchObject({
      node: process.version,
      timeZone: "America/Toronto",
      database: { sqlite: expect.stringMatching(/^3\.\d+\.\d+$/), inboxWritable: true },
      container: {
        kind: "Unraid",
        hostName: "tower",
        containerName: "coachpotato",
        puid: "99",
        pgid: "100",
        umask: "022",
        uploadMaxMb: expect.any(Number),
      },
    });
    expect(r.platform).toMatch(/^[a-z0-9]+\/(amd64|arm64|[a-z0-9]+)$/);
    expect(r.database.migrations).toBeGreaterThan(0);
    expect(r.database.latestMigration).toMatch(/^\d{4}_/);
    expect(r.database.sizeBytes).toBeGreaterThan(0);
    expect(r.database.backupCopy).toMatchObject({ writable: true, last: null });
    expect(new Date(r.serverTime).toString()).not.toBe("Invalid Date");
  });

  it("shows Docker or no container when HOST_OS isn't Unraid", async () => {
    vi.stubEnv("HOST_OS", "");
    const kind = (await about(admin)).json().runtime.container.kind;
    expect(["Docker", "Not in a container"]).toContain(kind);
  });

  it("never returns anything secret-looking, for any role", async () => {
    vi.stubEnv("COACHPOTATO_TEST_SECRET", "s3cr3t-do-not-show");
    vi.stubEnv("HOST_OS", "Unraid");
    const keys: string[] = [];
    const walk = (v: unknown) => {
      if (Array.isArray(v)) for (const x of v) walk(x);
      else if (v && typeof v === "object")
        for (const [k, x] of Object.entries(v)) {
          keys.push(k);
          walk(x);
        }
    };
    for (const s of [admin, editor, viewer]) {
      const res = await about(s);
      const body = res.body;
      walk(res.json());
      for (const secret of [
        PASSWORD,
        s.csrf,
        s.cookie.split("=")[1] ?? "",
        "s3cr3t-do-not-show",
        "test-control-token",
      ])
        expect(body).not.toContain(secret);
    }
    expect(
      keys.filter(
        (k) =>
          /(?:token|secret|password|passwd|session|cookie|csrf|apikey|api_key|credential)/i.test(
            k,
          ) || /^env$/i.test(k),
      ),
    ).toEqual([]);
  });

  it("lists every shipped component from the notices generator, plus runtime and assets", async () => {
    const c = (await about(viewer)).json().components;
    const generated = JSON.parse(
      readFileSync(join(ROOT, "apps/api/src/about/components.json"), "utf8"),
    );
    expect(c.items).toEqual(generated.components);
    expect(c.count).toBe(c.items.length);
    expect(c.count).toBe(c.packages + 4);
    expect(c.noticesUrl).toBe("/api/about/notices");
    const names = c.items.map((x: { name: string }) => x.name);
    expect(names.slice(0, 4)).toEqual([
      "Node.js",
      expect.stringMatching(/^Debian \d+ \(\w+\) slim/),
      "Roboto (font, bundled in pdfmake)",
      "pdf.js (bundled in unpdf)",
    ]);
    for (const x of c.items) {
      expect(x.homepage).toMatch(/^https?:\/\//);
      expect(x.version).not.toBe("");
      expect(x.licence).not.toBe("");
    }
    // The Node.js version is the Dockerfile's base image.
    const docker = readFileSync(join(ROOT, "Dockerfile"), "utf8");
    expect(docker).toContain(`node:${c.items[0].version}-`);
  });

  it("matches THIRD_PARTY_NOTICES.md row for row (one source; CI fails on drift)", () => {
    const notices = readFileSync(join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
    const table = (heading: string) => {
      const part = notices.split(`## ${heading}\n`)[1]?.split("\n## ")[0] ?? "";
      return part
        .split("\n")
        .filter(
          (l) => l.startsWith("| ") && !l.startsWith("| Package") && !l.startsWith("| Component"),
        )
        .map((l) =>
          l
            .split("|")
            .slice(1, 4)
            .map((x) => x.trim()),
        );
    };
    const { packages, components } = JSON.parse(
      readFileSync(join(ROOT, "apps/api/src/about/components.json"), "utf8"),
    );
    const pkgRows = table("All production packages");
    expect(pkgRows.length).toBe(packages);
    expect(
      components
        .filter((x: { kind: string }) => x.kind === "package")
        .map((x: { name: string; version: string; licence: string }) => [
          x.name,
          x.version,
          x.licence,
        ]),
    ).toEqual(pkgRows);
    expect(
      components
        .filter((x: { kind: string }) => x.kind !== "package")
        .map((x: { name: string; version: string; licence: string }) => [
          x.name,
          x.version,
          x.licence,
        ]),
    ).toEqual(table("Runtime, base image and bundled assets"));
    expect(notices).toMatch(/^- \d+ production packages\./m);
    expect(notices).toContain(`- ${packages} production packages.`);
  });

  it("serves the full notices text to signed-in users", async () => {
    expect((await app.inject({ url: "/api/about/notices" })).statusCode).toBe(401);
    const res = await app.inject({ url: "/api/about/notices", headers: { cookie: viewer.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/plain/);
    expect(res.body).toContain("# Third-party notices");
  });
});
