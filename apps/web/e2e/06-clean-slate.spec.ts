/**
 * Runs last: clearing the data would move every other spec's numbers. The clean slate's Done
 * dialog has exactly one button, "Close", and it closes the dialog.
 */
import { expect, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

test("Clear data: the Done dialog has one button, Close", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto("/settings?tab=backups");
  await page.getByRole("button", { name: "Clear data…" }).click();
  const clear = page.getByRole("dialog", { name: "Clear data, keep settings?" });
  await clear.getByRole("button", { name: "Clear data", exact: true }).click();

  const done = page.getByRole("dialog", { name: "Done" });
  await expect(done.getByTestId("clean-slate-backup")).toContainText("pre-clear-data");
  await expect(done.getByRole("button")).toHaveCount(1);
  await expect(done.getByRole("button")).toHaveAccessibleName("Close");
  await done.getByRole("button", { name: "Close" }).click();
  await expect(done).toHaveCount(0);
});
