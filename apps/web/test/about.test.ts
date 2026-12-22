import type { AboutResponse } from "@coachpotato/schema";
import { describe, expect, it } from "vitest";
import { diagnosticsText, fmtBytes, fmtUptime, versionLabel } from "../src/lib/about";

const app: AboutResponse["app"] = {
  name: "Coach Potato",
  version: "0.8.0",
  dev: false,
  commit: "f169f2979c22c1326aa08412ce55ac450efd185a",
  commitUrl: "https://github.com/yanko/coachpotato/commit/f169f29",
  buildDate: "2026-12-21T10:11:12Z",
  releaseNotesUrl: "https://github.com/yanko/coachpotato/releases/tag/v0.8.0",
  repoUrl: "https://github.com/yanko/coachpotato",
  licence: "MIT",
  copyright: "Copyright (c) 2026 Sample",
  credit: "Built with Claude (Anthropic).",
};
const about: AboutResponse = {
  app,
  components: { packages: 1, count: 1, items: [], noticesUrl: "/api/about/notices" },
  runtime: {
    node: "v26.15.0",
    platform: "linux/amd64",
    os: "Debian GNU/Linux 13 (trixie)",
    uptimeSeconds: 93_784,
    timeZone: "America/Toronto",
    serverTime: "2026-12-21T15:00:00.000Z",
    database: {
      sqlite: "3.54.1",
      migrations: 8,
      latestMigration: "0007_statements_status_lock",
      sizeBytes: 5_400_000,
      configDir: "/config",
      inboxDir: "/inbox",
      inboxWritable: true,
      backupCopy: {
        dir: "/backup-copy",
        writable: false,
        last: { at: "2026-12-21T03:00:00.000Z", ok: false, error: "EACCES" },
      },
    },
    container: {
      kind: "Unraid",
      hostOs: "Unraid",
      hostName: "tower",
      containerName: "coachpotato",
      puid: "99",
      pgid: "100",
      umask: "022",
      runningAs: "99:100",
      uploadMaxMb: 50,
      logLevel: "info",
      trustProxy: "false",
      port: 8080,
    },
  },
};

describe("About helpers", () => {
  it("labels the version with the short commit, or dev", () => {
    expect(versionLabel(app)).toBe("v0.8.0 · f169f29");
    expect(versionLabel({ ...app, commit: null, dev: true })).toBe("v0.8.0 · dev");
  });

  it("formats bytes and uptime", () => {
    expect(fmtBytes(512)).toBe("512 B");
    expect(fmtBytes(5_400_000)).toBe("5.1 MB");
    expect(fmtBytes(300 * 1024)).toBe("300 KB");
    expect(fmtUptime(93_784)).toBe("1 d 2 h");
    expect(fmtUptime(3_700)).toBe("1 h 1 min");
    expect(fmtUptime(59)).toBe("0 min");
  });

  it("writes the diagnostics from the allow-listed fields only", () => {
    const t = diagnosticsText(about);
    expect(t).toContain("Coach Potato 0.8.0\nCommit: f169f2979c22c1326aa08412ce55ac450efd185a");
    expect(t).toContain("Platform: linux/amd64");
    expect(t).toContain("Migrations: 8 (0007_statements_status_lock)");
    expect(t).toContain("Inbox: /inbox (writable: yes)");
    expect(t).toContain(
      "Backup copy: /backup-copy (writable: no; last copy: 2026-12-21T03:00:00.000Z failed)",
    );
    expect(t).toContain("Host: Unraid\nContainer name: coachpotato");
    expect(t).toContain("PUID/PGID: 99/100 (running as 99:100)");
    expect(t).not.toMatch(/token|password|cookie|session|csrf/i);
    // The host name is in the dialog, but bug reports leave it out.
    expect(t).not.toContain("tower");
  });

  it("says when it's a dev build and has no runtime block", () => {
    const t = diagnosticsText({
      ...about,
      app: { ...app, dev: true, commit: null, buildDate: null },
      runtime: undefined,
    });
    expect(t).toBe("Coach Potato 0.8.0 (dev build)\nCommit: unknown\nBuild date: unknown\n");
  });
});
