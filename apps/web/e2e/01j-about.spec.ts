/**
 * Version label + About dialog: the label is in the sidebar footer on every page, opens the
 * dialog (keyboard and Escape work), sections follow the role (runtime for admins only), the
 * components filter and sort work, diagnostics copy. Screenshots in light, dark and phone.
 * Runs after 01 (admin exists). The e2e server is a dev build: no commit, "· dev".
 */
import { join } from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

const OUT = join(import.meta.dirname, "screenshots");
const VIEWER = { username: "avery", password: "about viewer e2e passphrase" };

async function signIn(page: Page, who = ADMIN) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(who.username);
  await page.getByLabel("Password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
}

const label = (page: Page) => page.getByRole("button", { name: /^About Coach Potato, version / });
const dialog = (page: Page) => page.getByRole("dialog", { name: "About Coach Potato" });

async function openAbout(page: Page) {
  await label(page).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByText(/^\d+ components$/)).toBeVisible();
}

/** A viewer, through an invite made with the admin's session. */
async function makeViewer(browser: Browser, admin: Page) {
  const me = await (await admin.request.get("/api/auth/me")).json();
  const inv = await admin.request.post("/api/invites", {
    headers: { "x-csrf-token": me.csrfToken },
    data: { username: VIEWER.username, role: "viewer" },
  });
  expect(inv.status()).toBe(201);
  const ctx = await browser.newContext();
  const acc = await ctx.request.post("/api/auth/invite/accept", {
    data: { token: (await inv.json()).token, password: VIEWER.password },
  });
  expect(acc.status()).toBe(201);
  await ctx.clearCookies();
  return ctx;
}

test("version label opens About; admin sees runtime, filter, sort, copy, Escape", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // The sign-in page shows the version only.
  await page.goto("/login");
  const health = await (await page.request.get("/api/health")).json();
  await expect(page.getByText(`v${health.version}`, { exact: true })).toBeVisible();
  await expect(page.getByText(/ · (dev|[0-9a-f]{7})$/)).toHaveCount(0);

  await signIn(page);
  for (const path of ["/", "/usage", "/settings"]) {
    await page.goto(path);
    await expect(label(page)).toHaveText(`v${health.version} · dev`);
  }

  // Keyboard: focus the label, Enter opens, Escape closes and focus returns.
  await label(page).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  const d = dialog(page);
  for (const h of ["App", "Runtime and environment", "Open-source components"])
    await expect(d.getByRole("heading", { name: h, exact: true })).toBeVisible();
  await expect(d.getByText("Built with Claude (Anthropic).")).toBeVisible();
  await expect(d.getByText(/^MIT\. Copyright \(c\) \d{4} /)).toBeVisible();
  await expect(d.getByRole("link", { name: "github.com/yanko/coachpotato" })).toHaveAttribute(
    "href",
    "https://github.com/yanko/coachpotato",
  );
  await expect(d.getByText("Node.js", { exact: true }).first()).toBeVisible();
  await expect(d.getByText(/^v\d+\.\d+\.\d+$/)).toBeVisible(); // the Node version

  // Components: the count, the filter, sorting.
  const total = Number(((await d.getByText(/^\d+ components$/).textContent()) ?? "").split(" ")[0]);
  expect(total).toBeGreaterThan(100);
  const filter = d.getByLabel("Filter open-source components");
  await filter.fill("roboto");
  await expect(d.getByTestId("component-row")).toHaveCount(1);
  await expect(d.getByText(`1 of ${total} components`)).toBeVisible();
  await expect(d.getByRole("link", { name: /Roboto \(font, bundled in pdfmake\)/ })).toBeVisible();
  await filter.fill("");
  await expect(d.getByText(`${total} components`, { exact: true })).toBeVisible();
  const nameHead = d.getByRole("columnheader", { name: "Component" });
  await nameHead.getByRole("button").click();
  await expect(nameHead).toHaveAttribute("aria-sort", "ascending");
  await nameHead.getByRole("button").click();
  await expect(nameHead).toHaveAttribute("aria-sort", "descending");
  await expect(d.getByRole("link", { name: /Full licence texts/ })).toHaveAttribute(
    "href",
    "/api/about/notices",
  );

  // Copy diagnostics (admin), then Escape.
  await d.getByRole("button", { name: "Copy diagnostics" }).click();
  await expect(page.getByText("Diagnostics copied")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(label(page)).toBeFocused();
  expect(errors).toEqual([]);
});

test("a viewer gets no runtime block and no diagnostics copy", async ({ page, browser }) => {
  await signIn(page);
  const ctx = await makeViewer(browser, page);
  const vp = await ctx.newPage();
  await signIn(vp, VIEWER);
  await openAbout(vp);
  const d = dialog(vp);
  await expect(d.getByRole("heading", { name: "App", exact: true })).toBeVisible();
  await expect(d.getByRole("heading", { name: "Open-source components" })).toBeVisible();
  await expect(d.getByRole("heading", { name: "Runtime and environment" })).toHaveCount(0);
  await expect(d.getByRole("button", { name: "Copy diagnostics" })).toHaveCount(0);
  const body = await (await vp.request.get("/api/about")).json();
  expect(body.runtime).toBeUndefined();
  await vp.keyboard.press("Escape");
  await expect(dialog(vp)).toHaveCount(0);
  await ctx.close();
});

for (const theme of ["light", "dark"] as const) {
  test(`About dialog screenshot, ${theme}`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem("coachpotato-theme", t), theme);
    await signIn(page);
    await openAbout(page);
    await page.screenshot({ path: join(OUT, `about-${theme}.png`) });
    await dialog(page)
      .getByRole("heading", { name: "Open-source components" })
      .scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(OUT, `about-components-${theme}.png`) });
  });
}

test("About dialog at phone width (through the sidebar sheet)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click();
  await openAbout(page);
  await page.screenshot({ path: join(OUT, "about-phone.png") });
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
});
