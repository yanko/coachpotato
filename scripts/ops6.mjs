#!/usr/bin/env node
/**
 * OPS-6: prove the linux/amd64 image runs on a CPU without AVX2 (SPEC OPS-6). Release gate.
 *
 *   node scripts/ops6.mjs --image <ref> [--harness binfmt|chroot] [--controls <ref>]
 *
 * Harnesses (both run the negative and positive controls first; without a passing negative
 * control the app result means nothing and the script fails):
 *   binfmt  `docker run --platform linux/amd64 -e QEMU_CPU=SandyBridge`. Needs amd64 emulation
 *           through QEMU binfmt (CI: ubuntu-24.04-arm + docker/setup-qemu-action). Docker
 *           Desktop on Apple silicon uses Rosetta, which ignores QEMU_CPU: the controls catch it.
 *   chroot  the image's root filesystem runs under `qemu-x86_64 -cpu SandyBridge` inside a
 *           native helper container (Debian's qemu-user). Works on any Docker host: a Mac, an
 *           x86 or arm runner.
 *
 * Controls (docker/ops6): /avx2 (one vpaddd ymm) must die with SIGILL (exit 132) under
 * SandyBridge and exit 0 under Haswell; /sse2 must exit 0 under SandyBridge.
 * App smoke under SandyBridge: better-sqlite3 loads and runs SQL; the real server starts,
 * migrates a fresh /config, answers /api/health, takes one write and one read through the API;
 * `coachpotato backup` (VACUUM INTO) succeeds. Exit 132 or "illegal instruction" anywhere fails.
 * Each docker command has a time limit (3 min to run, 10 min to build or prepare): a hang fails
 * the check instead of the CI job's timeout. Commands never run as PID 1 (binfmt: --init).
 *
 * Cross-platform: plain Node driving the docker CLI.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const root = resolve(import.meta.dirname, "..");
const { values: opt } = parseArgs({
  options: {
    image: { type: "string" },
    harness: { type: "string", default: "binfmt" },
    controls: { type: "string" },
    "min-qemu": { type: "string", default: "8.0" },
    // The binfmt image that registered QEMU (CI pins the same tag in docker/setup-qemu-action).
    "binfmt-image": { type: "string", default: "tonistiigi/binfmt:latest" },
    port: { type: "string", default: "18099" },
  },
});
if (!opt.image || !["binfmt", "chroot"].includes(opt.harness)) {
  console.error(
    "usage: node scripts/ops6.mjs --image <ref> [--harness binfmt|chroot] [--controls <ref>]",
  );
  process.exit(2);
}
const IMAGE = opt.image;
const PORT = Number(opt.port);
const HELPER_IMAGE =
  "debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0";
const SIGILL = 132;
const results = [];
const cleanups = [];
// Cleanup runs on every exit, including an exception, so no helper container is left behind.
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  for (const c of cleanups.reverse()) {
    try {
      c();
    } catch {}
  }
};
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

// Every docker call has a time limit, so a hang fails this gate in minutes instead of using up the
// CI job's timeout. `onTimeout` removes what a killed `docker run` leaves running.
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const RUN_TIMEOUT_MS = 3 * 60_000;
function docker(
  args,
  { input, allowFail = true, quiet = false, timeoutMs = DEFAULT_TIMEOUT_MS, onTimeout } = {},
) {
  const r = spawnSync("docker", args, {
    encoding: "utf8",
    input,
    maxBuffer: 1 << 28,
    timeout: timeoutMs,
    killSignal: "SIGKILL",
  });
  const timedOut = r.error?.code === "ETIMEDOUT";
  if (timedOut) onTimeout?.();
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}${timedOut ? `\n[timed out after ${timeoutMs / 1000} s]` : ""}`;
  if (!quiet && out.trim())
    console.log(
      out
        .trimEnd()
        .split("\n")
        .map((l) => `    ${l}`)
        .join("\n"),
    );
  if (!allowFail && r.status !== 0)
    throw new Error(`docker ${args.join(" ")} failed (${timedOut ? "timed out" : r.status})`);
  // `id`: the container ID `docker run -d` / `docker create` print on stdout. Only stdout, and
  // only a 64-hex line: on a fresh host, pull progress and platform warnings come first.
  const id = (r.stdout ?? "").match(/^[0-9a-f]{64}$/m)?.[0] ?? "";
  // 124, as timeout(1) reports it: never 0 and never 132, so a hang can't pass a check.
  return { code: timedOut ? 124 : r.status, out, id };
}
/** The new container's ID, or a clear failure. */
function containerId(r, what) {
  if (!r.id) throw new Error(`${what}: docker printed no container ID:\n${r.out}`);
  return r.id;
}
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  return ok;
}
function finish() {
  cleanup();
  const failed = results.filter((r) => !r.ok);
  console.log(
    `\nOPS-6 (${opt.harness}): ${results.length - failed.length}/${results.length} checks passed`,
  );
  if (failed.length) {
    console.error(`OPS-6 FAILED: ${failed.map((f) => f.name).join("; ")}`);
    process.exit(1);
  }
}
const illegal = (s) => /illegal instruction|SIGILL/i.test(s);
const version = (s) => {
  const m = /(\d+)\.(\d+)/.exec(s ?? "");
  return m ? Number(m[1]) * 1000 + Number(m[2]) : -1;
};
const checkQemu = (out) => {
  const v = /version (\d+\.\d+(?:\.\d+)?)/.exec(out)?.[1];
  return check(
    `qemu-x86_64 >= ${opt["min-qemu"]}`,
    !!v && version(v) >= version(opt["min-qemu"]),
    v ?? "unknown",
  );
};

// ---------------------------------------------------------------- controls image
let controls = opt.controls;
if (!controls) {
  controls = "coachpotato-ops6-controls:local";
  console.log("Building the control binaries (docker/ops6) …");
  docker(
    [
      "buildx",
      "build",
      "--platform",
      "linux/amd64",
      "--load",
      "-t",
      controls,
      join(root, "docker/ops6"),
    ],
    {
      allowFail: false,
      quiet: true,
    },
  );
}

// ---------------------------------------------------------------- harness: run an amd64 command
/** Runs argv inside the amd64 environment with the given CPU model; returns {code, out}. */
let run;
let startServer;
let execInServer;
let stopServer;

if (opt.harness === "binfmt") {
  checkQemu(
    docker(
      ["run", "--rm", "--entrypoint", "/usr/bin/qemu-x86_64", opt["binfmt-image"], "--version"],
      { quiet: true },
    ).out,
  );
  // --init: the command must not be PID 1. QEMU ends a guest that hits an illegal instruction
  // by sending SIGILL to itself, and the kernel drops that signal for PID 1, so QEMU would
  // hang instead of exiting 132 (this hung the first v0.1.0 release run).
  let n = 0;
  run = (img, cpu, argv, entry) => {
    const name = `coachpotato-ops6-${process.pid}-${++n}`;
    return docker(
      [
        "run",
        "--rm",
        "--init",
        "--name",
        name,
        "--platform",
        "linux/amd64",
        "-e",
        `QEMU_CPU=${cpu}`,
        "--entrypoint",
        entry ?? argv[0],
        img,
        ...(entry ? argv : argv.slice(1)),
      ],
      {
        timeoutMs: RUN_TIMEOUT_MS,
        onTimeout: () => docker(["rm", "-f", name], { quiet: true, timeoutMs: 60_000 }),
      },
    );
  };
  let id = "";
  startServer = () => {
    id = containerId(
      docker(
        [
          "run",
          "-d",
          "--init",
          "--platform",
          "linux/amd64",
          "-e",
          "QEMU_CPU=SandyBridge",
          "-e",
          "INBOX_DIR=",
          "-p",
          `127.0.0.1:${PORT}:8080`,
          IMAGE,
        ],
        { allowFail: false, quiet: true },
      ),
      "server container",
    );
    cleanups.push(() => docker(["rm", "-f", id], { quiet: true }));
  };
  execInServer = (argv) => docker(["exec", id, ...argv], { timeoutMs: RUN_TIMEOUT_MS });
  stopServer = () => {
    const logs = docker(["logs", id], { quiet: true }).out;
    const state = docker(["inspect", id, "--format", "{{.State.Status}} {{.State.ExitCode}}"], {
      quiet: true,
    }).out.trim();
    return { logs, state };
  };
} else {
  // chroot: export the image's filesystem and the controls into a work dir, run them under an
  // explicit qemu-x86_64 inside a helper container on the host's own platform.
  const work = mkdtempSync(join(tmpdir(), "coachpotato-ops6-"));
  cleanups.push(() => rmSync(work, { recursive: true, force: true }));
  const exportFs = (img, tar) => {
    const cid = containerId(
      docker(["create", "--platform", "linux/amd64", img, "/x"], {
        allowFail: false,
        quiet: true,
      }),
      `docker create ${img}`,
    );
    docker(["export", cid, "-o", join(work, tar)], { allowFail: false, quiet: true });
    docker(["rm", cid], { quiet: true });
  };
  console.log("Exporting the image's root filesystem …");
  exportFs(IMAGE, "rootfs.tar");
  exportFs(controls, "controls.tar");
  const helper = containerId(
    docker(
      [
        "run",
        "-d",
        "--rm",
        "-v",
        `${work}:/work`,
        "-p",
        `127.0.0.1:${PORT}:8080`,
        HELPER_IMAGE,
        "sleep",
        "infinity",
      ],
      { allowFail: false, quiet: true },
    ),
    "helper container",
  );
  cleanups.push(() => docker(["rm", "-f", helper], { quiet: true }));
  // A timed-out command keeps running in the helper until cleanup removes the helper.
  const sh = (script, quiet = false, timeoutMs = RUN_TIMEOUT_MS) =>
    docker(["exec", helper, "sh", "-c", script], { quiet, timeoutMs });
  console.log("Preparing the helper (qemu-user) …");
  const prep = sh(
    `set -e; apt-get update -qq >/dev/null; apt-get install -y -qq --no-install-recommends qemu-user >/dev/null;
     mkdir -p /r; tar -xf /work/rootfs.tar -C /r; tar -xf /work/controls.tar -C /r;
     cp "$(command -v qemu-x86_64)" /r/qemu-x86_64;
     (ldd /r/qemu-x86_64 2>&1 || true) | head -1; /r/qemu-x86_64 --version | head -1`,
    false,
    DEFAULT_TIMEOUT_MS,
  );
  if (prep.code !== 0) throw new Error("helper preparation failed");
  checkQemu(prep.out);
  const q = (cpu, argv, env = "") =>
    `${env} /usr/sbin/chroot /r /qemu-x86_64 -cpu ${cpu} ${argv.join(" ")}`;
  run = (_img, cpu, argv) => sh(q(cpu, argv));
  startServer = () =>
    sh(
      `mkdir -p /r/tmp/config && (${q("SandyBridge", ["/usr/local/bin/node", "/app/apps/api/src/main.ts"], "env -i PATH=/usr/local/bin:/usr/bin:/bin HOST=0.0.0.0 PORT=8080 CONFIG_DIR=/tmp/config INBOX_DIR= WEB_DIST=/app/apps/web/dist NODE_ENV=production")} > /work/server.log 2>&1; echo "exit $?" >> /work/server.log) &`,
      true,
    );
  execInServer = (argv) =>
    sh(
      q(
        "SandyBridge",
        ["/usr/local/bin/node", "/app/apps/api/src/cli.ts", ...argv.slice(1)],
        "env -i PATH=/usr/local/bin:/usr/bin:/bin CONFIG_DIR=/tmp/config",
      ),
    );
  stopServer = () => ({ logs: sh("cat /work/server.log", true).out, state: "chroot" });
}

// ---------------------------------------------------------------- 1. controls
console.log("\n1. Controls");
const neg = run(controls, "SandyBridge", ["/avx2"]);
const negOk = check(
  "negative control: AVX2 binary dies with SIGILL under SandyBridge",
  neg.code === SIGILL || illegal(neg.out),
  `exit ${neg.code}`,
);
check(
  "positive control: SSE2 binary runs under SandyBridge",
  run(controls, "SandyBridge", ["/sse2"]).code === 0,
);
check(
  "positive control: AVX2 binary runs under Haswell",
  run(controls, "Haswell", ["/avx2"]).code === 0,
);
if (!negOk) {
  check(
    "harness enforces the CPU model",
    false,
    "harness does not enforce CPU model; the app result would be meaningless",
  );
  finish();
}

if (opt.harness === "binfmt") {
  const info = run(
    IMAGE,
    "SandyBridge",
    ["-c", "grep -m1 'model name' /proc/cpuinfo; grep -c avx2 /proc/cpuinfo || true"],
    "sh",
  );
  check(
    "QEMU_CPU reached QEMU: /proc/cpuinfo shows no avx2",
    /\n0\s*$/.test(info.out.trim().replace(/^/, "\n")),
    info.out.split("\n")[0],
  );
}

// ---------------------------------------------------------------- 2. app under SandyBridge
console.log("\n2. App under SandyBridge");
const load = run(IMAGE, "SandyBridge", [
  "/usr/local/bin/node",
  "-e",
  opt.harness === "binfmt"
    ? "const D=require('/app/apps/api/node_modules/better-sqlite3');const d=new D(':memory:');d.exec('create table t(x)');d.prepare('insert into t values (?)').run(41);console.log('sqlite',d.prepare('select sqlite_version() v, x+1 y from t').get())"
    : `"const D=require('/app/apps/api/node_modules/better-sqlite3');const d=new D(':memory:');d.exec('create table t(x)');d.prepare('insert into t values (?)').run(41);console.log('sqlite',d.prepare('select sqlite_version() v, x+1 y from t').get())"`,
]);
check(
  "better-sqlite3 loads and runs SQL",
  load.code === 0 && /y: 42/.test(load.out) && !illegal(load.out),
  `exit ${load.code}`,
);

startServer();
const base = `http://127.0.0.1:${PORT}`;
let healthy = false;
for (let i = 0; i < 180 && !healthy; i++) {
  try {
    healthy = (await fetch(`${base}/api/health`)).ok;
  } catch {}
  if (!healthy) await new Promise((r) => setTimeout(r, 1000));
}
check("server starts, migrates a fresh /config, /api/health = 200", healthy);
if (!healthy) {
  // Say why: the server's last lines (a missing module, a failed migration…).
  const { logs } = stopServer();
  console.log(
    logs
      .trim()
      .split("\n")
      .slice(-30)
      .map((l) => `    ${l}`)
      .join("\n"),
  );
}

if (healthy) {
  const password = randomBytes(18).toString("base64url");
  const setup = await fetch(`${base}/api/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "ops6", password }),
  });
  const cookie = (setup.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const { csrfToken } = await setup.json();
  check("write: first-run admin created", setup.status === 201 && !!cookie);
  const put = await fetch(`${base}/api/settings/instance.name`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie, "x-csrf-token": csrfToken },
    body: JSON.stringify({ value: "ops6 smoke" }),
  });
  check("write: setting saved", put.ok, `HTTP ${put.status}`);
  const got = await (await fetch(`${base}/api/settings`, { headers: { cookie } })).json();
  check("read: setting read back", got?.settings?.["instance.name"]?.value === "ops6 smoke");

  const backup = execInServer(["coachpotato", "backup"]);
  check(
    "coachpotato backup (VACUUM INTO)",
    backup.code === 0 && /coachpotato-backup/.test(backup.out) && !illegal(backup.out),
    `exit ${backup.code}`,
  );
}

const { logs, state } = stopServer();
check(
  "no SIGILL / illegal instruction in the server logs",
  !illegal(logs) && !/exit 132/.test(logs) && !/\s132$/.test(state),
  state,
);
finish();
