/**
 * SPEC §4.15 in the browser. The server answers rate fetches from saved snapshots
 * (COACHPOTATO_RATE_FIXTURES), so nothing goes online: the seed pages check as up to date; a
 * broken template fails Test plainly; a new source (a synthetic page) shows a diff that applies.
 */
import { expect, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

test("Rate sources: check, test, save, add, apply", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto("/settings?tab=rates");
  await expect(page.getByTestId("rate-sources")).toContainText("OEB electricity prices (RPP)");
  await expect(page.getByTestId("rate-sources")).toContainText(
    "Hydro One residential delivery rates",
  );

  // The seed pages match the stored tables.
  await page.getByTestId("rate-check").click();
  const sources = page.getByTestId("rate-check-source");
  await expect(sources).toHaveCount(2);
  await expect(sources.nth(0)).toContainText("Up to date");
  await expect(sources.nth(1)).toContainText("Up to date");
  await expect(page.getByTestId("rate-apply")).toHaveCount(0);

  // Test a broken template: plain failure, nothing saved; the good one parses.
  await page
    .getByTestId("rate-sources")
    .getByRole("row", { name: /OEB electricity prices/ })
    .getByRole("button", { name: "Edit & test" })
    .click();
  const good = await page.locator("#rs-template").inputValue();
  await page.locator("#rs-template").fill(good.replace('"^On-Peak"', '"^Peak hours"'));
  await page.getByTestId("rate-test").click();
  await expect(page.getByTestId("rate-error")).toContainText("no row matches /^Peak hours/");
  await page.locator("#rs-template").fill(good);
  await page.getByTestId("rate-test").click();
  await expect(page.getByTestId("rate-test-result")).toContainText(
    "Parsed completely. Nothing was saved.",
  );
  await expect(page.getByTestId("rate-test-checks")).toContainText("on-peak");
  await page.getByLabel("Note for this version (optional)").fill("e2e resave");
  await page.getByTestId("rate-save").click();
  await expect(page.getByText("Saved as version 2")).toBeVisible();
  await page.keyboard.press("Escape");

  // A new source on a synthetic page: added disabled, enabled, checked, applied.
  await page.getByRole("button", { name: "Add source" }).click();
  await page.getByLabel("Name").fill("Synthetic tiered");
  await page.getByLabel("Address (https only)").fill("https://rates.example/tiered");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByTestId("rate-sources")).toContainText("Synthetic tiered");
  await page.getByLabel("Enable Synthetic tiered").click(); // saved, then shown from the server
  await expect(page.getByLabel("Enable Synthetic tiered")).toBeChecked();

  await page.getByTestId("rate-check").click();
  const synthetic = page.getByTestId("rate-check-source").filter({ hasText: "Synthetic tiered" });
  await expect(synthetic).toContainText("Changes");
  const changes = synthetic.getByTestId("rate-changes");
  await expect(changes.getByRole("row", { name: /End-dated/ })).toContainText(
    "2026-11-01 → 2027-04-30",
  );
  await expect(changes.getByRole("row", { name: /New/ })).toContainText("2027-05-01 → open");
  await expect(changes.getByRole("row", { name: /New/ })).toContainText("tier 1 11.5");
  const applied = page.waitForResponse((r) => r.url().endsWith("/api/rates/apply"));
  await page.getByTestId("rate-apply").click();
  expect((await applied).status()).toBe(200);
  await expect(page.getByText("Applied 2 changes")).toBeVisible();

  await page.goto("/settings?tab=tariffs");
  await expect(
    page.getByRole("button", { name: "Edit Tiered prices from 2027-05-01" }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Tiered prices" })).toContainText(
    /Synthetic tiered, checked \d{4}-\d{2}-\d{2}/,
  );

  // Leave the shared server as the other specs expect it: the synthetic source disabled.
  await page.goto("/settings?tab=rates");
  await page.getByLabel("Enable Synthetic tiered").click();
  await expect(page.getByLabel("Enable Synthetic tiered")).not.toBeChecked();
});
