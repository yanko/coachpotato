/** AUTH-3: invites, roles, disable/enable, reset links, last-admin protection, audit. */
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { makeApp, PASSWORD, type Session, setupAdmin } from "./helpers.ts";

// Each test drives a fresh app through several argon2id hashes; allow for a loaded CI runner.
vi.setConfig({ testTimeout: 30_000 });

type App = Awaited<ReturnType<typeof makeApp>>["app"];
const NEW_PASSWORD = "another long password";
let ipN = 0;
const ip = () => `10.77.0.${++ipN % 250}`;

const sessionOf = (res: {
  cookies: { name: string; value: string }[];
  json: () => { csrfToken: string };
}): Session => {
  const c = res.cookies.find((x) => x.name === "coachpotato_session");
  const cookie = `coachpotato_session=${c?.value}`;
  const csrf = res.json().csrfToken;
  return { cookie, csrf, headers: { cookie, "x-csrf-token": csrf } };
};

async function createInvite(app: App, admin: Session, username: string, role = "viewer") {
  const res = await app.inject({
    method: "POST",
    url: "/api/invites",
    headers: admin.headers,
    payload: { username, role },
  });
  return res;
}

async function accept(app: App, token: string, password = PASSWORD) {
  return app.inject({
    method: "POST",
    url: "/api/auth/invite/accept",
    remoteAddress: ip(),
    payload: { token, password },
  });
}

async function addUser(app: App, admin: Session, username: string, role = "viewer") {
  const inv = await createInvite(app, admin, username, role);
  expect(inv.statusCode, inv.body).toBe(201);
  const res = await accept(app, inv.json().token);
  expect(res.statusCode, res.body).toBe(201);
  return { session: sessionOf(res), id: res.json().user.id as number };
}

async function login(app: App, username: string, password = PASSWORD) {
  return app.inject({
    method: "POST",
    url: "/api/auth/login",
    remoteAddress: ip(),
    payload: { username, password },
  });
}

const me = (app: App, s: Session) => app.inject({ url: "/api/auth/me", headers: s.headers });
const actions = (db: Awaited<ReturnType<typeof makeApp>>["db"]) =>
  (
    db.$client.prepare("SELECT action FROM audit_log ORDER BY id").all() as { action: string }[]
  ).map((r) => r.action);

describe("AUTH-3 invites", () => {
  it("an invite is a one-time link: preview, accept, signed in with the invited role", async () => {
    const { app, db } = await makeApp();
    const admin = await setupAdmin(app);
    const inv = await createInvite(app, admin, "vera", "viewer");
    expect(inv.statusCode).toBe(201);
    const { token, invite } = inv.json();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // 7 days.
    const days = (Date.parse(invite.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);

    // Only the hash is stored, and the token never reaches the audit log.
    const row = db.$client.prepare("SELECT token_hash FROM invites").get() as {
      token_hash: string;
    };
    expect(row.token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    const dump = JSON.stringify(db.$client.prepare("SELECT * FROM audit_log").all());
    expect(dump).not.toContain(token);

    const preview = await app.inject({
      method: "POST",
      url: "/api/auth/invite/preview",
      payload: { token },
    });
    expect(preview.json()).toMatchObject({ username: "vera", role: "viewer" });

    const res = await accept(app, token);
    expect(res.statusCode).toBe(201);
    const vera = sessionOf(res);
    expect((await me(app, vera)).json().user).toMatchObject({ username: "vera", role: "viewer" });
    expect((await login(app, "vera")).statusCode).toBe(200);

    // Used: a second accept or preview fails with the same generic message.
    const again = await accept(app, token);
    expect(again.statusCode).toBe(404);
    expect(again.json().error).toMatch(/invalid, already used or expired/);

    const list = await app.inject({ url: "/api/users", headers: admin.headers });
    expect(
      list.json().users.find((u: { username: string }) => u.username === "vera"),
    ).toMatchObject({ role: "viewer", invitedBy: "admin", disabledAt: null });
    expect(actions(db)).toEqual(
      expect.arrayContaining([
        "user.invite_create",
        "auth.invite_preview",
        "user.invite_accept",
        "auth.invite_accept_failed",
      ]),
    );
  });

  it("expired and revoked invites can't be used; names can't clash", async () => {
    const { app, db } = await makeApp();
    const admin = await setupAdmin(app);
    const a = (await createInvite(app, admin, "late")).json();
    db.$client
      .prepare("UPDATE invites SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?")
      .run(a.invite.id);
    expect((await accept(app, a.token)).statusCode).toBe(404);

    const b = (await createInvite(app, admin, "revoked")).json();
    const rv = await app.inject({
      method: "POST",
      url: `/api/invites/${b.invite.id}/revoke`,
      headers: admin.headers,
    });
    expect(rv.statusCode).toBe(200);
    expect((await accept(app, b.token)).statusCode).toBe(404);

    expect((await createInvite(app, admin, "ADMIN")).statusCode).toBe(409); // existing user
    expect((await createInvite(app, admin, "pending")).statusCode).toBe(201);
    expect((await createInvite(app, admin, "Pending")).statusCode).toBe(409); // pending invite
    // An expired invite frees the name again.
    expect((await createInvite(app, admin, "late")).statusCode).toBe(201);

    const pending = await app.inject({ url: "/api/invites", headers: admin.headers });
    const names = pending.json().invites.map((i: { username: string }) => i.username);
    expect(names).toEqual(expect.arrayContaining(["pending", "late"]));
    expect(names).not.toContain("revoked");
  });

  it("invite and reset links are rate-limited like login", async () => {
    const { app } = await makeApp();
    await setupAdmin(app);
    for (const url of [
      "/api/auth/invite/accept",
      "/api/auth/invite/preview",
      "/api/auth/reset",
      "/api/auth/reset/preview",
    ]) {
      const codes: number[] = [];
      for (let i = 0; i < 11; i++) {
        const res = await app.inject({
          method: "POST",
          url,
          remoteAddress: "10.55.0.1",
          payload: { token: "x".repeat(43), password: PASSWORD },
        });
        codes.push(res.statusCode);
      }
      expect(
        codes.slice(0, 10).every((c) => c === 404),
        url,
      ).toBe(true);
      expect(codes[10], url).toBe(429);
    }
  });
});

describe("AUTH-3 roles", () => {
  it("a role change applies on the user's next request", async () => {
    const { app } = await makeApp();
    const admin = await setupAdmin(app);
    const eddie = await addUser(app, admin, "eddie", "editor");
    const put = () =>
      app.inject({
        method: "PUT",
        url: "/api/settings/plans.completeThreshold",
        headers: eddie.session.headers,
        payload: { value: 0.8 },
      });
    expect((await put()).statusCode).toBe(200);
    const res = await app.inject({
      method: "PATCH",
      url: `/api/users/${eddie.id}`,
      headers: admin.headers,
      payload: { role: "viewer" },
    });
    expect(res.statusCode).toBe(200);
    expect((await put()).statusCode).toBe(403);
    expect((await me(app, eddie.session)).json().user.role).toBe("viewer");
  });

  it("editors change settings but not backup settings", async () => {
    const { app } = await makeApp();
    const admin = await setupAdmin(app);
    const eddie = await addUser(app, admin, "eddie", "editor");
    const put = (s: Session, key: string, value: unknown) =>
      app.inject({
        method: "PUT",
        url: `/api/settings/${key}`,
        headers: s.headers,
        payload: { value },
      });
    expect((await put(eddie.session, "coach.gapEstimation", true)).statusCode).toBe(200);
    expect((await put(eddie.session, "backup.keep", 3)).statusCode).toBe(403);
    expect((await put(admin, "backup.keep", 3)).statusCode).toBe(200);
  });

  it("the last active admin can't be disabled or demoted", async () => {
    const { app, db } = await makeApp();
    const admin = await setupAdmin(app);
    const adminId = (await me(app, admin)).json().user.id;
    const demote = (id: number, s = admin) =>
      app.inject({
        method: "PATCH",
        url: `/api/users/${id}`,
        headers: s.headers,
        payload: { role: "editor" },
      });
    const disable = (id: number, s = admin) =>
      app.inject({ method: "POST", url: `/api/users/${id}/disable`, headers: s.headers });

    expect((await demote(adminId)).statusCode).toBe(409);
    expect((await disable(adminId)).statusCode).toBe(409);
    expect((await disable(adminId)).json().error).toMatch(/at least one active admin/);

    // A disabled second admin doesn't count as active.
    const ada = await addUser(app, admin, "ada", "admin");
    expect((await disable(ada.id)).statusCode).toBe(200);
    expect((await demote(adminId)).statusCode).toBe(409);

    // With two active admins, one may go; then the other is the last again.
    await app.inject({
      method: "POST",
      url: `/api/users/${ada.id}/enable`,
      headers: admin.headers,
    });
    expect((await demote(adminId)).statusCode).toBe(200);
    const adaSession = sessionOf(await login(app, "ada"));
    expect((await demote(ada.id, adaSession)).statusCode).toBe(409);
    expect(actions(db)).toEqual(
      expect.arrayContaining(["user.role_change_refused", "user.disable_refused", "user.enable"]),
    );
  });
});

describe("AUTH-3 disable and reset links", () => {
  it("disabling ends the user's sessions and blocks login; enabling restores it", async () => {
    const { app, db } = await makeApp();
    const admin = await setupAdmin(app);
    const vera = await addUser(app, admin, "vera");
    const second = sessionOf(await login(app, "vera"));
    const res = await app.inject({
      method: "POST",
      url: `/api/users/${vera.id}/disable`,
      headers: admin.headers,
    });
    expect(res.json()).toMatchObject({ ok: true, sessionsEnded: 2 });
    expect((await me(app, vera.session)).statusCode).toBe(401);
    expect((await me(app, second)).statusCode).toBe(401);
    expect((await login(app, "vera")).statusCode).toBe(401);
    // Never deleted.
    expect(db.$client.prepare("SELECT count(*) n FROM users").get()).toEqual({ n: 2 });

    await app.inject({
      method: "POST",
      url: `/api/users/${vera.id}/enable`,
      headers: admin.headers,
    });
    expect((await login(app, "vera")).statusCode).toBe(200);
  });

  it("a reset link sets a new password, clears lockout and ends every session", async () => {
    const { app, db } = await makeApp();
    const admin = await setupAdmin(app);
    const vera = await addUser(app, admin, "vera");
    // Lock the account with failed logins.
    for (let i = 0; i < 5; i++) await login(app, "vera", "wrong password!!");
    expect((await login(app, "vera")).statusCode).toBe(401);

    const link = (
      await app.inject({
        method: "POST",
        url: `/api/users/${vera.id}/reset-link`,
        headers: admin.headers,
      })
    ).json();
    const hours = (Date.parse(link.expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThan(24.1);
    // A second link replaces the first.
    const link2 = (
      await app.inject({
        method: "POST",
        url: `/api/users/${vera.id}/reset-link`,
        headers: admin.headers,
      })
    ).json();
    const reset = (token: string) =>
      app.inject({
        method: "POST",
        url: "/api/auth/reset",
        remoteAddress: ip(),
        payload: { token, password: NEW_PASSWORD },
      });
    expect((await reset(link.token)).statusCode).toBe(404);

    const preview = await app.inject({
      method: "POST",
      url: "/api/auth/reset/preview",
      payload: { token: link2.token },
    });
    expect(preview.json().username).toBe("vera");
    const res = await reset(link2.token);
    expect(res.statusCode).toBe(200);
    expect(res.json().sessionsEnded).toBe(1);
    expect((await me(app, vera.session)).statusCode).toBe(401);
    expect((await me(app, sessionOf(res))).statusCode).toBe(200);
    expect((await login(app, "vera", PASSWORD)).statusCode).toBe(401);
    expect((await login(app, "vera", NEW_PASSWORD)).statusCode).toBe(200);
    expect((await reset(link2.token)).statusCode).toBe(404); // one-time

    const dump = JSON.stringify(db.$client.prepare("SELECT * FROM audit_log").all());
    expect(dump).not.toContain(link2.token);
    expect(actions(db)).toEqual(
      expect.arrayContaining(["user.reset_link_create", "auth.password_reset"]),
    );
  });

  it("no reset link for a disabled user, and disabling voids an open one", async () => {
    const { app } = await makeApp();
    const admin = await setupAdmin(app);
    const vera = await addUser(app, admin, "vera");
    const link = (
      await app.inject({
        method: "POST",
        url: `/api/users/${vera.id}/reset-link`,
        headers: admin.headers,
      })
    ).json();
    await app.inject({
      method: "POST",
      url: `/api/users/${vera.id}/disable`,
      headers: admin.headers,
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/reset",
      remoteAddress: ip(),
      payload: { token: link.token, password: NEW_PASSWORD },
    });
    expect(res.statusCode).toBe(404);
    const again = await app.inject({
      method: "POST",
      url: `/api/users/${vera.id}/reset-link`,
      headers: admin.headers,
    });
    expect(again.statusCode).toBe(409);
  });
});
