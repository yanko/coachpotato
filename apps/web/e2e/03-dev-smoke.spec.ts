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
  "/settings?tab=delivery",
  "/settings?tab=rates",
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

// React StrictMode (dev only) disposes and remounts every chart at once. A synchronous ECharts
// render of the hour × day heatmap left a frame queued for the disposed chart, which threw
// "Cannot read properties of null (reading 'layerStack')" on every visit to Usage, and on a slow
// CI runner always. A 6× slower CPU makes it certain without the fix (setOption lazyUpdate).
test("charts survive StrictMode's dev remount on a slow CPU", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${DEV}/login`);
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${DEV}/`);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  const nav = page.getByRole("navigation", { name: "Main" });
  for (let i = 0; i < 3; i++) {
    await nav.getByRole("link", { name: "Usage" }).click();
    await page.getByRole("img", { name: /Load shape/ }).waitFor();
    await page.waitForTimeout(300);
    await nav.getByRole("link", { name: "Glossary" }).click();
    await page.waitForTimeout(300);
  }
  expect(errors).toEqual([]);
});
