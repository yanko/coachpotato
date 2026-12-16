import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/index.ts";
import { InboxWatcher, inboxProblem } from "../src/inbox.ts";
import { fixture, makeApp, setupAdmin, tempDir } from "./helpers.ts";

function setup(requireStable?: boolean) {
  const db = openDb(":memory:");
  const inboxDir = tempDir("coachpotato-inbox-");
  const w = new InboxWatcher(db, { inboxDir, configDir: tempDir(), requireStable });
  return { db, inboxDir, w };
}

describe("ING-7 inbox watcher", () => {
  it("imports, then moves to processed/ or failed/ with a .log sidecar", async () => {
    const { db, inboxDir, w } = setup(false);
    writeFileSync(join(inboxDir, "HH.CSV"), fixture("HH.CSV"));
    writeFileSync(join(inboxDir, "notes.txt"), "not data");
    writeFileSync(join(inboxDir, "broken.csv"), "this is not an efergy export");
    writeFileSync(join(inboxDir, ".partial"), "ignored dotfile");
    // A browser saving straight into the share: the temporary file waits for its rename.
    writeFileSync(join(inboxDir, "Unconfirmed 123.crdownload"), "half a download");
    writeFileSync(join(inboxDir, "usage.xml.part"), "half a download");

    const out = await w.scan(new Date("2026-12-14T12:00:00Z"));
    expect(out.map((o) => [o.file, o.error === undefined]).sort()).toEqual([
      ["HH.CSV", true],
      ["broken.csv", false],
      ["notes.txt", false],
    ]);
    expect(existsSync(join(inboxDir, "processed", "HH.CSV"))).toBe(true);
    const log = JSON.parse(readFileSync(join(inboxDir, "processed", "HH.CSV.log"), "utf8"));
    expect(log).toMatchObject({ ok: true, result: { status: "imported", diff: { new: 8463 } } });
    // ING-10: the delta, as a sentence and as numbers.
    expect(log.summary).toMatch(
      /^Added 8,463 hours \([\d,.]+ kWh\); no new conflicts; data now runs through 2026-12-10 11:00\.$/,
    );
    expect(log.result.delta).toEqual([
      expect.objectContaining({ sensor: "000000", granularity: "hour", new: 8463, removed: 0 }),
    ]);
    expect(existsSync(join(inboxDir, "failed", "notes.txt.log"))).toBe(true);
    expect(existsSync(join(inboxDir, "failed", "broken.csv.log"))).toBe(true);
    expect(existsSync(join(inboxDir, "Unconfirmed 123.crdownload"))).toBe(true);
    expect(existsSync(join(inboxDir, "usage.xml.part"))).toBe(true);
    expect(existsSync(join(inboxDir, ".partial"))).toBe(true);

    const actions = db.$client
      .prepare(
        "SELECT actor_type, actor_name, action FROM audit_log WHERE action LIKE 'import.%' ORDER BY action",
      )
      .all();
    expect(actions).toEqual([
      { actor_type: "system", actor_name: "inbox", action: "import.commit" },
      { actor_type: "system", actor_name: "inbox", action: "import.reject" },
      { actor_type: "system", actor_name: "inbox", action: "import.reject" },
    ]);

    // the same file again: skipped as a duplicate, still moved, never overwrites the first
    writeFileSync(join(inboxDir, "HH.CSV"), fixture("HH.CSV"));
    const again = await w.scan(new Date("2026-12-14T13:00:00Z"));
    expect(again[0]?.result?.status).toBe("already_imported");
    expect(again[0]?.movedTo).toMatch(/processed[/\\]HH\.2026-12-14T13-00-00-000Z\.CSV$/);
  });

  it("waits until a file is unchanged between two scans", async () => {
    const { inboxDir, w } = setup();
    const path = join(inboxDir, "DD.CSV");
    writeFileSync(path, fixture("DD.CSV").subarray(0, 100));
    expect(await w.scan()).toEqual([]);
    writeFileSync(path, fixture("DD.CSV"));
    expect(await w.scan()).toEqual([]);
    const done = await w.scan();
    expect(done).toHaveLength(1);
    expect(done[0]?.result?.status).toBe("imported");
  });
});

// v0.1.x: with /inbox unmounted (root-owned), mkdir processed/ threw EACCES at startup and the
// server exited. An unusable inbox now pauses with one warning and resumes once it's fixed.
// Root ignores file modes, so these can't run as root.
describe.skipIf(process.getuid?.() === 0)("ING-7 inbox without write access", () => {
  it("pauses with one warning, never throws, and resumes when writable again", async () => {
    const db = openDb(":memory:");
    const inboxDir = tempDir("coachpotato-inbox-");
    writeFileSync(join(inboxDir, "HH.CSV"), fixture("HH.CSV"));
    chmodSync(inboxDir, 0o555);
    const warnings: object[] = [];
    const log = { info: () => {}, error: () => {}, warn: (o: object) => warnings.push(o) };
    try {
      expect(inboxProblem(inboxDir)).toMatch(/isn't writable.*EACCES/);
      const w = new InboxWatcher(db, { inboxDir, configDir: tempDir(), requireStable: false, log });
      expect(await w.scan()).toEqual([]);
      expect(await w.scan()).toEqual([]);
      expect(warnings).toHaveLength(1);
      chmodSync(inboxDir, 0o755);
      const done = await w.scan();
      expect(done.map((o) => o.result?.status)).toEqual(["imported"]);
      expect(existsSync(join(inboxDir, "processed", "HH.CSV"))).toBe(true);
    } finally {
      chmodSync(inboxDir, 0o755);
    }
  });

  it("GET /api/inbox reports the problem instead of failing", async () => {
    const inboxDir = tempDir("coachpotato-inbox-");
    chmodSync(inboxDir, 0o555);
    try {
      const { app } = await makeApp({ inboxDir });
      const s = await setupAdmin(app);
      const r = await app.inject({ url: "/api/inbox", headers: { cookie: s.cookie } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ enabled: true, problem: expect.stringMatching(/EACCES/) });
    } finally {
      chmodSync(inboxDir, 0o755);
    }
  });
});
