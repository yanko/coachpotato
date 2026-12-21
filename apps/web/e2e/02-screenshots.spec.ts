/**
 * Screenshots of every page in light and dark mode (and a phone width), for a visual check of
 * layout problems. Written to e2e/screenshots/ (git-ignored).
 */
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

const OUT = join(import.meta.dirname, "screenshots");
const PAGES = [
  ["dashboard", "/"],
  ["usage", "/usage"],
  ["costs", "/costs"],
  ["health", "/health"],
  ["adjustments", "/adjustments"],
  ["imports", "/imports"],
  ["guide", "/guide"],
  ["settings-general", "/settings"],
  ["settings-sensors", "/settings?tab=sensors"],
  ["settings-tariffs", "/settings?tab=tariffs"],
  ["settings-delivery", "/settings?tab=delivery"],
  ["settings-rates", "/settings?tab=rates"],
  ["settings-holidays", "/settings?tab=holidays"],
  ["settings-backups", "/settings?tab=backups"],
  ["coach", "/coach"],
  ["statements", "/statements"],
  ["settings-statements", "/settings?tab=statements"],
  ["users", "/users"],
  ["activity-audit", "/activity/audit"],
  ["activity-logs", "/activity/logs"],
  ["account", "/account"],
  ["glossary", "/glossary"],
] as const;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("status")).toHaveCount(0); // no "Loading…"
  await page.waitForTimeout(1200); // ECharts entry animation
}

for (const theme of ["light", "dark"] as const) {
  test(`all pages, ${theme}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.addInitScript((t) => localStorage.setItem("coachpotato-theme", t), theme);
    await signIn(page);
    for (const [name, path] of PAGES) {
      await page.goto(path);
      await settle(page);
      await page.screenshot({ path: join(OUT, `${name}-${theme}.png`), fullPage: true });
    }
    expect(errors).toEqual([]);
  });
}

test("login page, then every page at phone width and a few at tablet width", async ({ page }) => {
  await page.goto("/login");
  await page.screenshot({ path: join(OUT, "login-light.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  for (const [name, path] of PAGES) {
    await page.goto(path);
    await settle(page);
    await page.screenshot({ path: join(OUT, `${name}-phone.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 820, height: 1180 });
  for (const [name, path] of PAGES.filter(([n]) =>
    ["dashboard", "usage", "costs", "coach"].includes(n),
  )) {
    await page.goto(path);
    await settle(page);
    await page.screenshot({ path: join(OUT, `${name}-tablet.png`), fullPage: true });
  }
});
