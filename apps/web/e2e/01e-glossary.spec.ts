/**
 * ⓘ tooltips and the Glossary page in the browser. Runs after 01 (admin + data exist).
 *
 * - Every ⓘ rendered on every page maps to a glossary entry.
 * - Hover timing uses Playwright's fake clock, so it can't flake on a slow CI runner: closed at
 *   HOVER_DELAY_MS − 100 ms, open at HOVER_DELAY_MS + 50 ms.
 * - Keyboard (focus opens, Escape closes) and touch (tap toggles, tap outside closes).
 */
import { devices, expect, type Page, test } from "@playwright/test";
import { HOVER_DELAY_MS } from "../src/components/info-tip";
import { GLOSSARY, TERMS } from "../src/lib/glossary";
import { ADMIN } from "./fixtures";

const PAGES = [
  "/",
  "/usage",
  "/costs",
  "/coach",
  "/health",
  "/imports",
  "/adjustments",
  "/activity/audit",
];

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
}

const popover = (page: Page) => page.locator("[data-glossary-popover]");

test("every ⓘ on every page resolves to a glossary entry", async ({ page }) => {
  await signIn(page);
  const seen = new Set<string>();
  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.locator("main h1").first()).toBeVisible();
    // Let the page's data load before collecting (tiles and charts render after their queries).
    await page.waitForLoadState("networkidle");
    const terms = await page
      .locator("[data-term]")
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-term") ?? ""));
    expect(terms.length, `${path} has ⓘs`).toBeGreaterThan(0);
    for (const t of terms) {
      expect(Object.hasOwn(GLOSSARY, t), `${path}: ⓘ "${t}" has no glossary entry`).toBe(true);
      seen.add(t);
    }
    // Each button is labelled with its entry's name.
    const first = page.locator("[data-term]").first();
    const key = (await first.getAttribute("data-term")) as keyof typeof GLOSSARY;
    await expect(first).toHaveAccessibleName(`About ${GLOSSARY[key].term}`);
  }
  expect(seen.size).toBeGreaterThan(20);
});

test("hover opens after the delay (fake clock), leaving closes it", async ({ page }) => {
  await signIn(page);
  await page.waitForLoadState("networkidle");
  const tip = page.locator('[data-term="alwaysOnLoad"]');
  await expect(tip).toBeVisible();
  await page.clock.install();
  await tip.hover();
  await page.clock.runFor(HOVER_DELAY_MS - 100);
  await expect(popover(page)).toHaveCount(0);
  await page.clock.runFor(150);
  await expect(popover(page)).toBeVisible();
  await expect(popover(page)).toContainText(GLOSSARY.alwaysOnLoad.short);
  // Moving away closes it after a short grace period.
  await page.mouse.move(5, 5);
  await page.clock.runFor(300);
  await expect(popover(page)).toHaveCount(0);
  // A quick pass over the icon never opens it.
  await tip.hover();
  await page.clock.runFor(100);
  await page.mouse.move(5, 5);
  await page.clock.runFor(HOVER_DELAY_MS * 2);
  await expect(popover(page)).toHaveCount(0);
});

test("keyboard: focus opens, Escape closes; the link goes to the glossary entry", async ({
  page,
}) => {
  await signIn(page);
  await page.waitForLoadState("networkidle");
  const tip = page.locator('[data-term="coverage"]').first();
  await expect(tip).toBeVisible();
  // A key press first, so the browser treats the next focus as keyboard focus.
  await page.keyboard.press("Shift");
  await tip.focus();
  await expect(popover(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popover(page)).toHaveCount(0);

  await tip.click();
  await popover(page).getByRole("link", { name: "More in the glossary" }).click();
  await expect(page).toHaveURL(/\/glossary#coverage$/);
  await expect(page.locator('[data-glossary-entry="coverage"]')).toBeInViewport();
});

test("touch: a tap opens it, a tap outside closes it", async ({ browser }) => {
  const ctx = await browser.newContext({ ...devices["Pixel 7"] });
  const page = await ctx.newPage();
  await signIn(page);
  await page.waitForLoadState("networkidle");
  const tip = page.locator('[data-term="measuredLast12"]');
  await tip.tap();
  await expect(popover(page)).toBeVisible();
  await expect(popover(page)).toContainText(GLOSSARY.measuredLast12.short);
  // Tap well away from the popover (it can sit over the heading above the tile).
  const vp = page.viewportSize() ?? { width: 400, height: 800 };
  await page.touchscreen.tap(vp.width / 2, vp.height - 20);
  await expect(popover(page)).toHaveCount(0);
  await tip.tap();
  await expect(popover(page)).toBeVisible();
  await tip.tap();
  await expect(popover(page)).toHaveCount(0);
  await ctx.close();
});

test("glossary page lists every entry and filters", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Glossary" }).click();
  await expect(page.getByRole("heading", { name: "Glossary", level: 1 })).toBeVisible();
  await expect(page.locator("[data-glossary-entry]")).toHaveCount(TERMS.length);
  await page.getByLabel("Filter the glossary").fill("rebate");
  const shown = await page.locator("[data-glossary-entry]").count();
  expect(shown).toBeGreaterThan(0);
  expect(shown).toBeLessThan(TERMS.length);
  await expect(page.locator('[data-glossary-entry="statementOer"]')).toBeVisible();
});
