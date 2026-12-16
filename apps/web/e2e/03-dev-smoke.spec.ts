/**
 * Every page through the Vite dev server (HMR build, pre-bundled deps), failing on any console
 * error or uncaught exception. Runs after 01 has created the admin and imported data.
 */
import { expect, test } from "@playwright/test";
import { devPort } from "../playwright.config";
import { ADMIN } from "./fixtures";

const DEV = `http://127.0.0.1:${devPort}`;
const PAGES = [
  "/",
  "/usage",
  "/costs",
  "/coach",
  "/health",
  "/adjustments",
  "/imports",
  "/guide",
  "/settings",
  "/users",
  "/activity/audit",
  "/activity/logs",
  "/account",
  "/glossary",
  "/settings?tab=sensors",
  "/settings?tab=tariffs",
  "/settings?tab=holidays",
  "/settings?tab=backups",
];

test("every page loads under the Vite dev server without console errors", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  await page.goto(`${DEV}/login`);
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${DEV}/`);
  for (const path of PAGES) {
    await page.goto(`${DEV}${path}`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("status")).toHaveCount(0);
    await expect(page.locator("main h1")).toBeVisible();
    // Charts render after data arrives; give ECharts a beat to throw if it's going to.
    await page.waitForTimeout(500);
  }
  expect(errors).toEqual([]);
});
