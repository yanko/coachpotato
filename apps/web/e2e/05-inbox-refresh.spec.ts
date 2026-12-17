/**
 * v0.6.1: a file dropped in the inbox shows up on an open page without a reload, with a
 * "New data imported — updated" toast. Last, so the extra import doesn't move other specs' numbers.
 */
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ADMIN, FIXTURE_DIR } from "./fixtures";
import { E2E_INBOX } from "./paths";

test.skip(!!process.env.E2E_BASE_URL, "needs the e2e server's inbox folder");

test("an inbox import refreshes the open page", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto("/imports");
  await expect(page.getByRole("heading", { name: "Imports", level: 1 })).toBeVisible();
  await expect(page.getByText("calculator.synthetic.xlsx")).toHaveCount(0);
  // Give the watcher its first look before the file arrives.
  await page.waitForResponse((r) => r.url().endsWith("/api/imports/latest"));

  copyFileSync(
    join(FIXTURE_DIR, "calculator.synthetic.xlsx"),
    join(E2E_INBOX, "calculator.synthetic.xlsx"),
  );
  const toast = page.getByText("New data imported — updated");
  await expect(toast).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("calculator.synthetic.xlsx, from the inbox")).toBeVisible();
  await expect(
    page.getByRole("table").getByText("calculator.synthetic.xlsx").first(),
  ).toBeVisible();
});
