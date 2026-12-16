/**
 * ING-10 in the browser, with the synthetic rolling-window pair: the dry run says what an import
 * will add, the result what it added, and the Dashboard shows how far each source reaches.
 * Only the newer DD is committed (one new day), so the hourly figures other specs check stay put.
 */
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ADMIN, FIXTURE_DIR } from "./fixtures";

const ROLLING = join(FIXTURE_DIR, "rolling", "day2");

test("an import shows its delta summary; Dashboard shows Data through", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("data-through-clamp")).toContainText("Dec 10, 2026 11:00");

  await page.goto("/imports");
  const choose = page.getByLabel("Choose files to import");

  // Dry run of the next day's HH: 27 new hours, nothing written.
  await choose.setInputFiles(join(ROLLING, "HH.CSV"));
  const hh = page.getByTestId("import-summary-HH.CSV");
  await expect(hh).toContainText(/Will add 27 hours \([\d.,]+ kWh\)/);
  await expect(hh).toContainText("data will run through 2026-12-11 14:00");

  // Commit the next day's DD: one new day.
  await choose.setInputFiles(join(ROLLING, "DD.CSV"));
  const dd = page.getByTestId("import-summary-DD.CSV");
  await expect(dd).toContainText(/^DD\.CSV: Will add 1 day/);
  await page.getByRole("button", { name: "Import 1 file" }).click();
  await expect(dd).toContainText(
    /^DD\.CSV: Added 1 day \([\d.,]+ kWh\); 30 earlier days unchanged; no new conflicts; data now runs through 2026-12-10\.$/,
  );

  await page.getByRole("link", { name: "Dashboard" }).first().click();
  await expect(page.getByTestId("data-through-import")).toContainText("DD.CSV");
});
