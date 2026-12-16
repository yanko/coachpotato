/**
 * SPEC Phase 3 AC: first-run admin → upload the 3 synthetic CSVs → coverage and the issue groups
 * (gap, dropout, duplicates) plus suspect edges are shown.
 */
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ADMIN, FIXTURE_DIR } from "./fixtures";

test("first-run admin → upload 3 CSVs → coverage and issue groups", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup/);

  // Step 1: create the admin
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN.password);
  await page.getByLabel("Confirm password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Create admin" }).click();
  await expect(page).toHaveURL(/step=2/);

  // Step 2: upload HH, DD, MM → dry run first
  await page
    .getByLabel("Choose files to import")
    .setInputFiles(["HH.CSV", "DD.CSV", "MM.CSV"].map((f) => join(FIXTURE_DIR, f)));
  const diff = page.getByRole("table", { name: "Dry-run diff" });
  await expect(diff).toBeVisible();
  const hh = diff.getByRole("row", { name: /HH\.CSV/ });
  await expect(hh).toContainText("8,465"); // rows
  await expect(hh).toContainText("8,463"); // new keys
  await expect(hh).toContainText("339"); // dropout hours
  await expect(hh).toContainText("189"); // gap hours
  await expect(diff.getByText("Ready")).toHaveCount(3);

  await page.getByRole("button", { name: "Import 3 files" }).click();
  await expect(diff.getByText("Imported", { exact: true })).toHaveCount(3);
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 3: data health
  await expect(page).toHaveURL(/step=3/);
  const line = page.getByTestId("health-line");
  // Health = coverage of the last 12 months (8,760 h), the data spans a little less.
  await expect(line).toContainText("92.7");
  await expect(line).toContainText("3 issues, 1 flag to review");
  // The counts in the sentence are the rows of the table under it (SPEC §4.2).
  const groups = page.getByRole("table", { name: "Issues and flags" });
  await expect(groups.locator('[data-class="issue"]')).toHaveCount(3);
  await expect(groups.locator('[data-class="flag"]')).toHaveCount(1);
  for (const kind of ["gap", "dropout", "duplicate"]) {
    await expect(groups.getByTestId(`issue-group-${kind}`)).toHaveAttribute("data-class", "issue");
  }
  const edges = groups.getByTestId("issue-group-suspect_edge");
  await expect(edges).toHaveAttribute("data-class", "flag");
  await expect(edges.getByRole("cell").last()).toHaveText("2"); // excluded from totals
  await expect(page.getByTestId("issue-group-dropout")).toContainText("339 h");
  await expect(page.getByTestId("issue-group-gap")).toContainText("189 h");

  await page.getByRole("button", { name: "Go to the dashboard" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("health-line")).toContainText("92.7");
  // Dashboard plan card: complete-month totals as on Costs & Plans, never scaled to a year.
  const plans = page.getByTestId("dashboard-plan-totals");
  await expect(plans).toContainText("$831.51");
  await expect(plans).toContainText("$832.65");
  await expect(plans).not.toContainText("/ yr");

  // Data Health page: whole-series coverage and every suspect edge in the table
  await page.getByRole("link", { name: "Data Health" }).click();
  await expect(page.getByTestId("coverage-total")).toHaveText("93.9%");
  await expect(page.getByTestId("totals-window")).toContainText(
    "Dec 15, 2025 00:00 – Dec 10, 2026 11:00",
  );
  await page.getByRole("radio", { name: "Suspect edges" }).click();
  await expect(
    page.getByRole("table", { name: "Data quality issues" }).getByRole("row"),
  ).toHaveCount(7); // header + 6
});

test("sign out and back in; wrong password is refused", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill("not the password at all");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("Invalid username or password");
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("button", { name: "User menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
});
