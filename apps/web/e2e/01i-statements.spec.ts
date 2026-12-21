/**
 * Tenant statements: create → preview → issue → download, void → re-issue (SPEC §4.16 AC).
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

    // A fixed month inside the synthetic data (the default, the last complete month, moves
    // with the calendar).
    await expect(page.getByLabel("Month")).not.toHaveValue("");
    await page.getByLabel("Month").fill("2026-04");
    await expect(page.getByLabel("Fixed charge", { exact: true })).toHaveValue("not_included");
    await page.getByTestId("statement-create").click();
    const frame = page.frameLocator('[data-testid="statement-preview-frame"]');
    await expect(frame.getByText("April 2026").first()).toBeVisible({ timeout: 30_000 });
    await expect(frame.getByText("Sample Tenant")).toBeVisible();
    await expect(frame.getByText(/This is not a bill from Hydro One/)).toBeVisible();
    await expect(frame.getByText("Hydro One bills referenced")).toBeVisible();
    await page.getByTestId("statement-regenerate").click();

    await page.getByTestId("statement-issue").click();
    await expect(page.getByTestId("statement-download")).toBeVisible({ timeout: 60_000 });

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("statement-download").click(),
    ]);
    const first = download.suggestedFilename();
    expect(first).toMatch(/^coach-house-statement-CP-\d{4}-\d{3}\.pdf$/);

    // Void with a reason, then re-issue under a new number.
    await page.getByLabel("Void reason").fill("Issued for the wrong period");
    await page.getByTestId("statement-void").click();
    await expect(page.getByTestId("statement-reissue")).toBeVisible();
    await page.getByTestId("statement-reissue").click();
    await expect(page.getByTestId("statement-issue")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("statement-issue").click();
    await expect(page.getByTestId("statement-download")).toBeVisible({ timeout: 60_000 });
    const [second] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("statement-download").click(),
    ]);
    expect(second.suggestedFilename()).toMatch(/^coach-house-statement-CP-\d{4}-\d{3}\.pdf$/);
    expect(second.suggestedFilename()).not.toBe(first);
    await expect(page.getByText("void", { exact: true })).toBeVisible();
  });
});
