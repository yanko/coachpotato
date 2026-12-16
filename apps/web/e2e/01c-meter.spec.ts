/**
 * Green Button in the browser: import the synthetic shared-meter export, see the actual bills on
 * the dashboard, apply the clock check's suggestion on Data Health, the account (meter) source on
 * Costs and the coach-house statement.
 */
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

const SYNTHETIC = join(import.meta.dirname, "../../../tests/fixtures/synthetic");

test("Green Button import → actual bills → clock check → account costs", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto("/imports");
  await page
    .getByLabel("Choose files to import")
    .setInputFiles(join(SYNTHETIC, "green-button.synthetic.xml"));
  const diff = page.getByRole("table", { name: "Dry-run diff" });
  await expect(diff.getByText("Ready")).toHaveCount(1);
  await page.getByRole("button", { name: "Import 1 file" }).click();
  await expect(diff.getByText("Imported", { exact: true })).toHaveCount(1);

  await page.goto("/");
  const bills = page.getByTestId("actual-bills");
  await expect(bills).toContainText("Actual bills, last 4 periods");
  await expect(bills).toContainText("$1,380.87");
  await expect(bills).toContainText("equal billing");
  // The clamp is a sub-unit on this meter: plan advice now comes from the whole account.
  await expect(page.getByTestId("dashboard-plan-scope")).toHaveText(
    "for the whole Hydro One account",
  );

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

  // Costs opens on the account (meter); the clamp view is labelled informational.
  const req = page.waitForRequest(/\/api\/analytics\/costs\?.*sensor=\d+/);
  await page.goto("/costs");
  await req;
  await expect(page.getByRole("radio", { name: "Account (meter)" })).toBeChecked();
  await expect(page.getByText(/The whole account \(utility meter\)/)).toBeVisible();
  await expect(page.getByTestId("clamp-informational")).toHaveCount(0);
  await page.getByRole("radio", { name: /\(clamp\)$/ }).click();
  await expect(page.getByTestId("clamp-informational")).toContainText(
    "Coach house only — informational; the plan applies to the whole account",
  );

  // Coach house on the shared meter: the statement, its settings, no calibration for a sub-unit.
  await page.goto("/coach");
  await expect(page.getByTestId("coach-kpis")).toContainText("Coach house, usage all-in");
  const statement = page.getByRole("table", { name: "Coach-house statement" });
  await expect(statement).toContainText("Jan 2026");
  await expect(page.getByTestId("coach-kpis")).toContainText("52.7%"); // kWh share of the meter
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
});
