/**
 * Efergy first, then the Green Button (SPEC §4.14): the coach house is costed from the clamp
 * alone (Estimated); importing the synthetic shared-meter export lists the months it moved,
 * shows the actual bills, proposes the clock (applied by hand on Data Health), turns covered
 * months Billed, and moves plan advice to the whole account (the plan applies to it).
 */
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

const SYNTHETIC = join(import.meta.dirname, "../../../tests/fixtures/synthetic");

test("Efergy only → Green Button → moved months, bills, clock proposal, billed statement", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);

  // Efergy only: the coach house has a statement, every row Estimated, from the published table.
  await page.goto("/coach");
  const statement = page.getByRole("table", { name: "Coach-house statement" });
  await expect(statement).toContainText("Jan 2026");
  await expect(statement.locator('[data-provenance="billed"]')).toHaveCount(0);
  await expect(statement.locator('[data-provenance="estimated"]').first()).toBeVisible();
  // December 2025 is priced with 2025's rates (seeded since v0.6.1): no coverage warning.
  await expect(statement).toContainText("Table R1 from 2025-07-01");
  await expect(statement).toContainText("Table R1 from 2026-01-01");
  await expect(page.getByTestId("coach-warnings")).toHaveCount(0);
  // No meter data yet: the plan card is the coach house's own comparison, labelled as such.
  await page.goto("/");
  await expect(page.getByTestId("dashboard-plan-scope")).toHaveText(
    "coach house only — estimate; the plan applies to the whole account",
  );
  await page.goto("/costs");
  await expect(page.getByTestId("clamp-informational")).toContainText(
    "coach house only — estimate; the plan applies to the whole account",
  );

  await page.goto("/imports");
  await expect(page.getByTestId("hydro-one-download")).toHaveAttribute(
    "href",
    "https://www.hydroone.com/myaccount/green-button-download-my-data",
  );
  await page
    .getByLabel("Choose files to import")
    .setInputFiles(join(SYNTHETIC, "green-button.synthetic.xml"));
  const diff = page.getByRole("table", { name: "Dry-run diff" });
  await expect(diff.getByText("Ready")).toHaveCount(1);
  await page.getByRole("button", { name: "Import 1 file" }).click();
  await expect(diff.getByText("Imported", { exact: true })).toHaveCount(1);
  // EFC-9: the import lists the months it moved, from what to what and why.
  const moved = page.getByTestId("import-moved");
  await expect(moved).toContainText(/figures moved/);
  await expect(moved).toContainText(
    /coach cost: \$[\d,.]+ estimated → \$[\d,.]+ estimated \(rates now: Fit to 4 bills\)/,
  );

  await page.goto("/");
  const bills = page.getByTestId("actual-bills");
  await expect(bills).toContainText("Actual bills, last 4 periods");
  await expect(bills).toContainText("$1,380.87");
  await expect(bills).toContainText("equal billing");
  // EFC-10: with meter data the plan advice is for the whole account (the plan applies to it).
  await expect(page.getByTestId("dashboard-plan-scope")).toHaveText(
    "for the whole Hydro One account",
  );
  // EFC-8: the clock check's proposal is linked, not applied.
  await expect(page.getByTestId("clock-proposal")).toContainText("UTC−04:00 all year");

  // The synthetic meter data ends Apr 30, 2026: over 35 days ago, so the dashboard reminds.
  const stale = page.getByTestId("stale-meter-banner");
  await expect(stale).toContainText(
    "Hydro One meter data ends Apr 30, 2026 — download a new Green Button file (up to 24 months) and drop it into the inbox.",
  );
  await stale.getByRole("button", { name: "Dismiss until new meter data" }).click();
  await expect(stale).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("actual-bills")).toBeVisible();
  await expect(stale).toHaveCount(0); // dismissed for this data date
  await page.evaluate(() =>
    localStorage.setItem("coachpotato-stale-meter-dismissed", "2026-01-01T00:00:00Z"),
  );
  await page.reload();
  await expect(stale).toBeVisible(); // a dismissal for another data date doesn't count
  await expect(stale.getByTestId("hydro-one-download")).toHaveAttribute("target", "_blank");

  await page.goto("/health");
  const check = page.getByTestId("meter-check");
  await expect(check).toContainText("Clock check against the meter");
  await expect(check).toContainText("UTC−05:00 all year");
  await expect(page.getByTestId("meter-estimated")).toContainText(
    "6 hour(s) the utility marked as estimated",
  );
  // The synthetic clamp runs on UTC−04:00: one click applies it (audited).
  await check.getByRole("button", { name: "Apply UTC−04:00 all year" }).click();
  await expect(check.getByRole("button", { name: /^Apply/ })).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByTestId("actual-bills")).toBeVisible();
  await expect(page.getByTestId("clock-proposal")).toHaveCount(0);

  // Costs leads with the account (meter); the clamp view is the labelled fallback.
  const req = page.waitForRequest(/\/api\/analytics\/costs\?.*sensor=\d+/);
  await page.goto("/costs");
  await req;
  await expect(page.getByRole("radio", { name: "Account (meter)" })).toBeChecked();
  await expect(page.getByText(/The whole account \(utility meter\)/)).toBeVisible();
  await expect(page.getByTestId("clamp-informational")).toHaveCount(0);
  await page.getByRole("radio", { name: /\(clamp\)$/ }).click();
  await expect(page.getByTestId("clamp-informational")).toContainText(
    "coach house only — estimate; the plan applies to the whole account",
  );

  // Coach house on the shared meter: the statement, its settings, no calibration for a sub-unit.
  await page.goto("/coach");
  await expect(page.getByTestId("coach-kpis")).toContainText("Coach house, usage all-in");
  await expect(page.getByTestId("coach-kpis")).toContainText("Billed − estimate");
  await expect(statement).toContainText("Jan 2026");
  await expect(statement).toContainText("Bill from Jan 1, 2026");
  await expect(statement.locator('[data-provenance="billed"]')).toHaveCount(4);
  // The header gives the data's own range; billed figures explain the delivery split.
  await expect(page.getByTestId("coach-range")).toHaveText(
    "Data Sun, Dec 14, 2025 – Thu, Dec 10, 2026",
  ); // clock UTC−04:00: device 00:00 is 23:00 EST;
  await expect(statement.getByRole("button", { name: "About Billed", exact: true })).toHaveCount(4);
  await expect(statement).toContainText("Fit to 4 bills");
  await expect(statement).toContainText("Total");
  // At 1360 px with the sidebar open the whole statement fits, totals column included.
  const fits = () =>
    statement.evaluate((t) => t.scrollWidth <= (t.parentElement?.clientWidth ?? 0) + 1);
  expect(await fits()).toBe(true);
  await page.getByRole("radio", { name: "Bill period" }).click();
  await expect(statement).toContainText("Bill period");
  expect(await fits()).toBe(true);
  await expect(page.getByLabel("Coach house pays")).toHaveValue("not_included");
  await page.goto("/settings?tab=sensors");
  await expect(page.getByTestId("calibration-hidden")).toBeVisible();

  // Delivery rates: the seeded R1 rows, each with its source.
  await page.goto("/settings?tab=delivery");
  await expect(page.getByLabel("Class", { exact: true })).toHaveValue("R1");
  const rateRow = (text: string) => page.getByTestId("delivery-rate-row").filter({ hasText: text });
  await expect(rateRow("R1 2025-01-01").locator('[title*="EB-2024-0032"]')).toHaveCount(1);
  await expect(rateRow("R1 2026-07-01").locator('[title*="EB-2026-0146"]')).toHaveCount(1);

  // EFC-11: both clean slates preview from the live data (cancelled here; the API tests run them).
  await page.goto("/settings?tab=backups");
  await page.getByRole("button", { name: "Clear data…" }).click();
  const clear = page.getByRole("dialog", { name: "Clear data, keep settings?" });
  await expect(clear.getByTestId("will-delete")).toContainText("Hydro One bills");
  await expect(clear.getByTestId("will-keep")).toContainText("UTC−04:00 all year");
  await expect(clear).toContainText("pre-clear-data.zip");
  await clear.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Reset everything…" }).click();
  const reset = page.getByRole("dialog", { name: "Reset everything?" });
  await expect(reset.getByTestId("will-revert")).toContainText("UTC−04:00 all year →");
  await expect(reset.getByRole("button", { name: "Reset everything" })).toBeDisabled();
  await reset.getByRole("button", { name: "Cancel" }).click();
});
