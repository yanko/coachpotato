/**
 * Local-only (never in CI): two consecutive real Efergy exports imported in order give exactly the
 * delta the files imply. COACHPOTATO_REAL_DATA_DIR names a folder of dated export folders
 * (…/<date>/{HH,DD,MM}.CSV); the last two are used. Without it this test skips. Expected values
 * are derived from the files themselves, so nothing about the real data is written in the repo.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeApp, setupAdmin, upload } from "../helpers.ts";

const dir = process.env.COACHPOTATO_REAL_DATA_DIR;
const days = dir
  ? readdirSync(dir)
      .filter((d) => existsSync(join(dir, d, "HH.CSV")))
      .sort()
      .slice(-2)
  : [];

const file = (d: string, f: string) => ({
  name: `${f}.CSV`,
  bytes: readFileSync(join(dir as string, d, `${f}.CSV`)),
});
const keys = (d: string, f: string) => {
  const m = new Map<string, number>();
  for (const l of readFileSync(join(dir as string, d, `${f}.CSV`), "latin1")
    .replaceAll("\0", "")
    .split(/\r?\n/)
    .slice(1)) {
    const [k, v] = l.split(",");
    if (k && v) m.set(k.replaceAll('"', "").trim(), Number(v));
  }
  return m;
};

describe.skipIf(days.length < 2)("ING-10 real rolling-window pair (local only)", () => {
  it("matches the delta implied by the two exports", async () => {
    const [a, b] = days as [string, string];
    const { app, db } = await makeApp();
    const s = await setupAdmin(app);
    for (const f of ["HH", "DD", "MM"]) await upload(app, s, [file(a, f)]);

    const res = (
      await upload(
        app,
        s,
        ["HH", "DD", "MM"].map((f) => file(b, f)),
      )
    ).json().files;
    for (const [i, f] of (["HH", "DD"] as const).entries()) {
      const ka = keys(a, f);
      const kb = keys(b, f);
      const added = [...kb.keys()].filter((k) => !ka.has(k)).length;
      expect(res[i].delta[0], f).toMatchObject({
        new: added,
        changed: 0,
        removed: 0,
        conflictsAdded: 0,
      });
      // The older periods the newer export dropped are still stored.
      const dropped = [...ka.keys()].filter((k) => !kb.has(k));
      const g = f === "HH" ? "hour" : "day";
      const kept = dropped.filter(
        (k) =>
          db.$client
            .prepare("SELECT 1 FROM readings WHERE granularity = ? AND period_key = ?")
            .get(g, k) !== undefined,
      );
      expect(kept.length, `${f} dropped periods kept`).toBe(dropped.length);
    }
    const sameMm = readFileSync(join(dir as string, a, "MM.CSV")).equals(
      readFileSync(join(dir as string, b, "MM.CSV")),
    );
    if (sameMm) expect(res[2].status).toBe("already_imported");
    expect(
      (db.$client.prepare("SELECT count(*) AS n FROM import_conflicts").get() as { n: number }).n,
    ).toBe(0);
  });
});
