/**
 * Phase 4 acceptance in the browser: an override from the Usage chart, the layer toggle,
 * settings, Excel export, a backup and a rebuild. Runs after 01 (admin + data exist).
 */
import { expect, type Page, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
}

test("override from Usage → What changed? → layer toggle", async ({ page }) => {
  await signIn(page);
  await page.goto("/usage");
  await page.getByRole("link", { name: /Adjust this range/ }).click();
  await expect(page).toHaveURL(/\/adjustments\?from=/);
  // The form starts with the hours that were on screen (the last 14 days).
  await expect(page.getByLabel("To (hour starting, included)")).toHaveValue("2026-12-10T11:00");

  await page.getByLabel("From (hour starting)").fill("2026-01-05T00:00");
  await page.getByLabel("To (hour starting, included)").fill("2026-01-11T23:00");
  await page.getByLabel("What to do").selectOption("scale");
  await page.getByLabel("Percentage (%)").fill("110");
  await page.getByLabel("Reason").fill("Clamp slipped that week");
  await page.getByRole("button", { name: "Save override" }).click();
  await expect(page.getByText(/Override saved: 168 h/)).toBeVisible();

  const list = page.getByRole("table", { name: "Overrides" });
  await expect(list.getByRole("row")).toHaveCount(2);
  await expect(list).toContainText("Clamp slipped that week");
  const changes = page.getByRole("table", { name: "Totals per layer" });
  await expect(changes).toContainText("Jan 2026");

  // The header layer select drives every analytics request.
  const req = page.waitForRequest(/\/api\/analytics\/overview\?layer=cleaned/);
  await page.getByLabel("Data layer").selectOption("cleaned");
  await page.goto("/");
  await req;
  await page.getByLabel("Data layer").selectOption("calibrated");
});

test("settings: name, tariffs marked unverified, holidays, sensors", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");
  await page.getByLabel("Name").fill("coach house");
  await page.getByRole("button", { name: "Save" }).first().click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  await page.getByRole("tab", { name: "Tariffs" }).click();
  await expect(page).toHaveURL(/tab=tariffs/);
  await expect(page.getByRole("region", { name: "Time-of-Use prices" })).toBeVisible();
  await expect(page.getByText("Unverified").first()).toBeVisible();

  await page.getByRole("tab", { name: "Holidays" }).click();
  await expect(page.getByRole("table", { name: "Holidays" })).toContainText("Christmas");

  await page.getByRole("tab", { name: "Sensors" }).click();
  await expect(page.getByLabel("Calibration factor")).toHaveValue("1");
});

test("Excel export downloads an .xlsx", async ({ page }) => {
  await signIn(page);
  await page.goto("/costs");
  await page.getByRole("button", { name: "Export to Excel" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download" }).click();
  const d = await download;
  expect(d.suggestedFilename()).toMatch(/^coachpotato-.*-calibrated\.xlsx$/);
});

test("backup now, then rebuild from raw gives identical data", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await page.goto("/settings?tab=backups");
  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByText(/Backup written: coachpotato-coach-house-/)).toBeVisible();
  await expect(page.getByRole("table", { name: "Backups" })).toContainText("Manual");

  await page.getByRole("button", { name: "Rebuild…" }).click();
  const dialog = page.getByRole("dialog", { name: "Rebuild from raw files?" });
  await expect(dialog).toContainText("safety backup");
  await dialog.getByRole("button", { name: "Rebuild" }).click();
  await expect(page.getByText(/identical to before/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("table", { name: "Backups" })).toContainText("Before rebuild");

  await page.getByRole("button", { name: "Verify the chain" }).click();
  await expect(page.getByText(/Intact: /)).toBeVisible();
});

test("Backups card: where backups go, second copy, nightly; database download", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/settings?tab=backups");
  const status = page.getByTestId("backup-status");
  await expect(status).toContainText(/Backups go to.*backups/);
  await expect(page.getByTestId("backup-copy")).toHaveText(
    "Not set — backups live only in appdata; map /backup-copy to another share",
  );
  await expect(page.getByTestId("backup-nightly")).toContainText(/None yet|OK|Failed/);

  await page.getByRole("button", { name: "Download database (.sqlite)" }).click();
  const dialog = page.getByRole("dialog", { name: "Download the database" });
  await expect(dialog.getByRole("radio", { name: /Without credentials/ })).toBeChecked();
  await expect(dialog.getByTestId("db-full-warning")).toHaveCount(0);
  let download = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toMatch(
    /^coachpotato-coach-house-\d{8}-\d{6}\.sqlite$/,
  );

  await page.getByRole("button", { name: "Download database (.sqlite)" }).click();
  await dialog.getByRole("radio", { name: /Full copy/ }).check();
  await expect(dialog.getByTestId("db-full-warning")).toContainText("Keep this file private");
  download = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toMatch(/-full\.sqlite$/);
});
