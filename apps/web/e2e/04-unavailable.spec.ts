/** A 503 / network failure shows "Server unavailable, retrying…" and recovers by itself. */
import { expect, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

test("server unavailable → friendly retry state → recovers", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);

  // Behind a reverse proxy a stopped server looks like 503s; a dropped connection like abort.
  await page.route("**/api/**", (r) =>
    r.request().url().includes("/api/health")
      ? r.abort("connectionrefused")
      : r.fulfill({ status: 503, body: "Service Unavailable" }),
  );
  await page.goto("/usage");
  await expect(page.getByTestId("server-unavailable")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Server unavailable, retrying…" })).toBeVisible();

  await page.unroute("**/api/**");
  await expect(page.getByTestId("server-unavailable")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Usage", level: 1 })).toBeVisible();
});
