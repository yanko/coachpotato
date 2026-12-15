import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth/password.ts";
import { login, makeApp, PASSWORD, setupAdmin } from "./helpers.ts";

describe("AUTH-1 first-run admin", () => {
  it("argon2id hashes in PHC format and verifies", async () => {
    const h = await hashPassword("a long enough password");
    expect(h).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(await verifyPassword(h, "a long enough password")).toBe(true);
    expect(await verifyPassword(h, "a long enough passworD")).toBe(false);
    expect(await verifyPassword("garbage", "x")).toBe(false);
  });

  it("setup is open until an admin exists, then locked; no default credentials", async () => {
    const { app, db } = await makeApp();
    expect((await app.inject("/api/setup")).json()).toEqual({ needsSetup: true });
    // nothing to log in with before setup
    const none = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "admin" },
    });
    expect(none.statusCode).toBe(401);

    const short = await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { username: "admin", password: "short" },
    });
    expect(short.statusCode).toBe(400);

    const s = await setupAdmin(app);
    expect((await app.inject("/api/setup")).json()).toEqual({ needsSetup: false });
    const me = await app.inject({ url: "/api/auth/me", headers: { cookie: s.cookie } });
    expect(me.json().user).toMatchObject({ username: "admin", role: "admin" });

    const again = await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { username: "evil", password: PASSWORD },
    });
    expect(again.statusCode).toBe(409);
    const stored = db.$client.prepare("SELECT username, password_hash FROM users").all() as {
      username: string;
      password_hash: string;
    }[];
    expect(stored).toHaveLength(1);
    expect(stored[0]?.password_hash).not.toContain(PASSWORD);
  });
});

describe("AUTH-2 sessions", () => {
  it("cookie is httpOnly + SameSite=Lax; Secure only over HTTPS behind a trusted proxy", async () => {
    const { app } = await makeApp({ trustProxy: true });
    const res = await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { username: "admin", password: PASSWORD },
    });
    const c = res.cookies.find((x) => x.name === "coachpotato_session");
    expect(c).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
    expect(c?.secure).toBeFalsy();
    const https = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "x-forwarded-proto": "https" },
      payload: { username: "admin", password: PASSWORD },
    });
    expect(https.cookies.find((x) => x.name === "coachpotato_session")?.secure).toBe(true);
  });

  it("the session token is stored hashed, never in clear", async () => {
    const { app, db } = await makeApp();
    const s = await setupAdmin(app);
    const token = s.cookie.split("=")[1] as string;
    const rows = db.$client.prepare("SELECT id_hash FROM sessions").all() as { id_hash: string }[];
    expect(rows.map((r) => r.id_hash)).not.toContain(token);
  });

  it("mutating requests need the CSRF token and a same-origin Origin", async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    const noToken = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: s.cookie },
    });
    expect(noToken.statusCode).toBe(403);
    const cross = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "https://evil.example" },
      payload: { username: "admin", password: PASSWORD },
    });
    expect(cross.statusCode).toBe(403);
    const same = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { ...s.headers, origin: "http://localhost", host: "localhost:80" },
    });
    expect(same.statusCode).toBe(200);
    const me = await app.inject({ url: "/api/auth/me", headers: { cookie: s.cookie } });
    expect(me.statusCode).toBe(401);
  });

  it("same-origin check ignores default ports and refuses other hosts", async () => {
    const { sameOrigin } = await import("../src/app.ts");
    expect(sameOrigin("https://coachpotato.lan", "https://coachpotato.lan:443")).toBe(true);
    expect(sameOrigin("http://coachpotato.lan:8080", "http://coachpotato.lan:8080")).toBe(true);
    expect(sameOrigin("http://coachpotato.lan:8081", "http://coachpotato.lan:8080")).toBe(false);
    expect(sameOrigin("https://coachpotato.lan", "http://coachpotato.lan")).toBe(false);
    expect(sameOrigin("not a url", "http://coachpotato.lan")).toBe(false);
  });

  it("locks the account after 5 failed logins, even for the right password", async () => {
    const { app, db } = await makeApp();
    await setupAdmin(app);
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "admin", password: `wrong-${i}-xxxxxxxx` },
      });
      expect(r.statusCode).toBe(401);
    }
    const locked = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: PASSWORD },
    });
    expect(locked.statusCode).toBe(401);
    const actions = (
      db.$client
        .prepare("SELECT action FROM audit_log WHERE action LIKE 'auth.%' ORDER BY id")
        .all() as { action: string }[]
    ).map((r) => r.action);
    expect(actions).toEqual([
      "auth.setup_admin",
      ...Array(4).fill("auth.login_failed"),
      "auth.lockout",
      "auth.login_while_locked",
    ]);
    // unlocks after the lock window
    db.$client.prepare("UPDATE users SET locked_until = '2000-01-01T00:00:00.000Z'").run();
    await expect(login(app)).resolves.toBeTruthy();
  });

  it("rate-limits login attempts per IP", async () => {
    const { app } = await makeApp();
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const r = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: `u${i}`, password: "whatever-whatever" },
      });
      codes.push(r.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it("password change needs the current password and ends other sessions", async () => {
    const { app } = await makeApp();
    const a = await setupAdmin(app);
    const b = await login(app);
    const wrong = await app.inject({
      method: "POST",
      url: "/api/auth/password",
      headers: a.headers,
      payload: { currentPassword: "nope-nope-nope", newPassword: "another long password" },
    });
    expect(wrong.statusCode).toBe(403);
    const ok = await app.inject({
      method: "POST",
      url: "/api/auth/password",
      headers: a.headers,
      payload: { currentPassword: PASSWORD, newPassword: "another long password" },
    });
    expect(ok.json()).toEqual({ ok: true, otherSessionsEnded: 1 });
    expect(
      (await app.inject({ url: "/api/auth/me", headers: { cookie: b.cookie } })).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ url: "/api/auth/me", headers: { cookie: a.cookie } })).statusCode,
    ).toBe(200);
    await expect(login(app, "admin", "another long password")).resolves.toBeTruthy();
  });

  it("data routes need an admin session", async () => {
    const { app } = await makeApp();
    for (const url of [
      "/api/sensors",
      "/api/imports",
      "/api/conflicts",
      "/api/audit",
      "/api/audit/verify",
    ]) {
      expect((await app.inject(url)).statusCode, url).toBe(401);
    }
  });
});
