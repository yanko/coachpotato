/**
 * AUTH-3 in the browser: an admin invites a viewer, the viewer accepts the one-time link and
 * sees no edit controls, a direct API write as the viewer is refused, a reset link works, and
 * disabling the viewer ends their session. Runs after 01 (admin + data exist).
 */
import { type Browser, expect, type Page, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

const VIEWER_PASSWORD = "viewer e2e passphrase";

async function signIn(page: Page, username = ADMIN.username, password = ADMIN.password) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Open a one-time link in a fresh browser context (no admin cookie) and set a password. */
async function useLink(browser: Browser, url: string, password: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(url);
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  // The token is read from the fragment and dropped from the address bar.
  expect(new URL(page.url()).hash).toBe("");
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Repeat password").fill(password);
  await page.getByRole("button", { name: /Create account|Set password/ }).click();
  await expect(page).toHaveURL(/\/$/);
  return { ctx, page };
}

test("invite a viewer: read-only UI, API refuses writes, reset link, disable", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await page.getByRole("link", { name: "Users" }).click();
  await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();

  await page.getByLabel("Username").fill("vera");
  await page.getByLabel("Role", { exact: true }).selectOption("viewer");
  await page.getByRole("button", { name: "Create invite link" }).click();
  const link = await page.getByLabel("One-time link").inputValue();
  expect(link).toMatch(/\/invite#[A-Za-z0-9_-]{43}$/);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("table", { name: "Open invites" })).toContainText("vera");

  const { ctx, page: vera } = await useLink(browser, link, VIEWER_PASSWORD);
  // The UI hides what a viewer can't use.
  const nav = vera.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link", { name: "Dashboard" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Users" })).toHaveCount(0);
  await vera.goto("/imports");
  await expect(vera.getByRole("heading", { name: "Imports" })).toBeVisible();
  await expect(vera.getByText("Upload", { exact: true })).toHaveCount(0);
  await vera.goto("/adjustments");
  await expect(vera.getByText("Add an override")).toHaveCount(0);
  await vera.goto("/settings");
  await expect(vera.getByText(/Read-only: your role is viewer/)).toBeVisible();
  await expect(vera.getByRole("tab", { name: /Backups|Maintenance/ })).toHaveCount(0);
  await vera.goto("/users");
  await expect(vera).toHaveURL(/\/$/);
  // Activity (audit and logs) is admin-only: no nav entry, a 403 notice, and the API refuses.
  await expect(nav.getByRole("link", { name: "Audit" })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Logs" })).toHaveCount(0);
  await vera.goto("/activity/logs");
  await expect(vera.getByTestId("activity-forbidden")).toContainText("403");
  for (const url of ["/api/audit", "/api/logs", "/api/logs/export"]) {
    expect((await vera.request.get(url)).status(), url).toBe(403);
  }

  // The API enforces it regardless of the UI.
  const me = await (await vera.request.get("/api/auth/me")).json();
  expect(me.user).toMatchObject({ username: "vera", role: "viewer" });
  const write = await vera.request.put("/api/settings/plans.completeThreshold", {
    headers: { "x-csrf-token": me.csrfToken },
    data: { value: 0.8 },
  });
  expect(write.status()).toBe(403);
  expect((await vera.request.get("/api/users")).status()).toBe(403);

  // A reset link from the admin: new password, old sessions end.
  await page.reload();
  await page.getByRole("button", { name: "Reset link for vera" }).click();
  const resetUrl = await page.getByLabel("One-time link").inputValue();
  expect(resetUrl).toMatch(/\/reset#/);
  await page.getByRole("button", { name: "Done" }).click();
  const reset = await useLink(browser, resetUrl, `${VIEWER_PASSWORD} 2`);
  expect((await vera.request.get("/api/auth/me")).status()).toBe(401);

  // Disable: the user's sessions end at once (the reset link signed vera in).
  const veraAgain = reset.page;
  const row = page.getByRole("row", { name: /vera/ });
  await row.getByRole("button", { name: "Disable" }).click();
  await expect(row.getByText("Disabled")).toBeVisible();
  await veraAgain.goto("/usage");
  await expect(veraAgain).toHaveURL(/\/login/);

  // The last admin can't be demoted.
  const adminRow = page.getByRole("row", { name: /admin \(you\)/ });
  await adminRow.getByLabel("Role of admin").selectOption("viewer");
  await expect(page.getByText(/at least one active admin/)).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("row", { name: /admin \(you\)/ }).getByLabel("Role of admin"),
  ).toHaveValue("admin");
  await ctx.close();
  await reset.ctx.close();
});
