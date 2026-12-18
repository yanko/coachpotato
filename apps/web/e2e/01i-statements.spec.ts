/**
 * Tenant statements: create → preview → issue → download (SPEC §4.16 AC).
 * Uses Sample Landlord / Sample Tenant (never real PII).
 */
import { expect, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

test.describe("tenant statements", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Username").fill(ADMIN.username);
    await page.getByLabel("Password", { exact: true }).fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("settings → statements names, then create → preview → issue → download", async ({
    page,
  }) => {
    await page.goto("/settings?tab=statements");
    await expect(page.getByRole("tab", { name: "Statements" })).toBeVisible();

    await page.getByLabel("Issuer name").fill("Sample Landlord");
    await page.getByRole("button", { name: "Save" }).first().click();
    await page.getByLabel("Tenant name").fill("Sample Tenant");
    // The tenant name card's Save is the second Save after issuer name in DOM order when
    // only those two were edited; click the Save next to the tenant field.
    await page
      .locator("form")
      .filter({ has: page.getByLabel("Tenant name") })
      .getByRole("button", { name: "Save" })
      .click();

    await page.goto("/statements");
    await expect(page.getByRole("heading", { name: "Statements", exact: true })).toBeVisible();

    // Default period is last complete month; synthetic fixture covers 2026.
    await page.getByTestId("statement-create").click();
    await expect(page.getByTestId("statement-preview-frame")).toBeVisible({ timeout: 30_000 });
    const frame = page.getByTestId("statement-preview-frame");
    await expect(frame).toBeVisible();

    await page.getByTestId("statement-issue").click();
    await expect(page.getByTestId("statement-download")).toBeVisible({ timeout: 60_000 });

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("statement-download").click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^coach-house-statement-CP-\d{4}-\d{3}\.pdf$/);
  });
});
