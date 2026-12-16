/**
 * AUD-2 and LOG-3 in the browser: a setting change appears in the audit timeline with a
 * field diff, its request ID opens every log line for that request, a forced browser error
 * reaches the live Logs page within 5 s, a click is logged as an interaction, and Pause holds
 * new entries until Resume. The viewer's 403 is checked in 01d.
 */
import { expect, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

test("Activity: audit diff, request drill-down, live logs with Pause", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);

  // An audited change: log retention 14 → 7 days.
  await page.goto("/settings?tab=backups");
  await page.getByLabel("Keep (days)").fill("7");
  const saved = page.waitForResponse((r) => r.url().includes("/api/settings/logs.retentionDays"));
  await page.getByRole("button", { name: "Save log retention" }).click();
  expect((await saved).status()).toBe(200);

  // Audit: the sentence, the diff, the request link.
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Activity" })
    .click();
  await expect(page).toHaveURL(/\/activity\/audit$/);
  await expect(page.getByTestId("audit-chain")).toContainText("Chain intact");
  await page.getByLabel("Category").selectOption("settings");
  const entry = page
    .getByTestId("audit-entry")
    .filter({ hasText: "admin changed setting logs.retentionDays from 14 to 7." });
  await entry.getByRole("button").first().click();
  const detail = entry.getByTestId("audit-detail");
  await expect(detail.getByRole("table", { name: "Changes" })).toContainText("value");
  await expect(detail.getByRole("row", { name: /value/ })).toContainText("14");
  await expect(detail.getByRole("row", { name: /value/ })).toContainText("7");
  await expect(detail).toContainText("admin"); // role at the time
  await detail.getByRole("button", { name: "Show raw JSON" }).click();
  await expect(detail.locator("pre")).toContainText('"action": "setting.update"');
  await detail.getByRole("link", { name: /^[0-9a-f-]{36}$/ }).click();
  await expect(page).toHaveURL(/\/activity\/logs\?requestId=/);
  const panel = page.getByTestId("request-panel");
  await expect(panel).toContainText("PUT /api/settings/logs.retentionDays → 200");
  await expect(panel).toContainText("setting.update");

  // Logs, live.
  await page.getByRole("button", { name: "Show all logs" }).click();
  await expect(page.getByText("Live")).toBeVisible();
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error("e2e forced error one");
    });
  });
  await expect(page.getByTestId("log-row").filter({ hasText: "e2e forced error one" })).toBeVisible(
    {
      timeout: 5_000,
    },
  );

  // Pause: new entries are counted, not shown, until Resume. (The click on Pause is itself
  // logged as an interaction.)
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByTestId("logs-new-count")).toBeVisible();
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error("e2e forced error two");
    });
  });
  await expect(page.getByTestId("logs-new-count")).not.toHaveText("0 new", { timeout: 5_000 });
  await page.waitForTimeout(500);
  await expect(page.getByTestId("log-row").filter({ hasText: "e2e forced error two" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(
    page.getByTestId("log-row").filter({ hasText: "e2e forced error two" }),
  ).toBeVisible();
  await expect(
    page.getByTestId("log-row").filter({ hasText: 'Clicked "Pause" (button) on /activity/logs' }),
  ).toBeVisible({ timeout: 10_000 });
  const interaction = page.getByTestId("log-row").filter({ hasText: 'Clicked "Pause"' }).first();
  await expect(interaction).toHaveAttribute("data-category", "interaction");
  await expect(interaction).toContainText("admin");
  // Click names: the nav label once (not its screen-reader twin too), and an audit row by its
  // short name rather than its whole text.
  await page.getByLabel("Category").selectOption("interaction");
  await expect(
    page.getByTestId("log-row").filter({ hasText: /Clicked "Activity" \(link\) on \/settings/ }),
  ).toHaveCount(1);
  await expect(
    page.getByTestId("log-row").filter({ hasText: /Clicked "Audit entry #\d+" \(button\)/ }),
  ).toHaveCount(1);
  await expect(page.getByTestId("log-row").filter({ hasText: "ActivityActivity" })).toHaveCount(0);

  // Put the setting back so later specs see defaults.
  await page.request.put("/api/settings/logs.retentionDays", {
    headers: {
      "x-csrf-token": (await (await page.request.get("/api/auth/me")).json()).csrfToken,
    },
    data: { value: null },
  });
});
