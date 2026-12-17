/**
 * No-op audit (v0.6.1), the page controls: each one changes what the page shows (or the file it
 * downloads). Settings are covered by apps/api/test/settings-effect.test.ts and
 * apps/web/test/settings-editors.test.ts; the layer select, the Data Health issue filter, the
 * glossary filter and the Activity filters by 01-acceptance, 01b, 01e and 01g.
 * Runs after the meter spec (01c), so both the clamp and the meter have data.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";
import { ADMIN } from "./fixtures";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Runs `act` and expects `region`'s text to change. */
async function changes(region: Locator, act: () => Promise<unknown>) {
  await expect(region).not.toHaveText("");
  const before = await region.innerText();
  await act();
  await expect.poll(() => region.innerText(), { timeout: 10_000 }).not.toBe(before);
}

const pick = (page: Page, group: string, option: string | RegExp) =>
  page.getByRole("radiogroup", { name: group }).getByRole("radio", { name: option }).click();

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test("Costs & Plans: source, prices and basis each change the figures", async ({ page }) => {
  await page.goto("/costs");
  const main = page.locator("main");
  await expect(page.getByRole("radio", { name: "Account (meter)" })).toBeChecked();
  await changes(main, () => pick(page, "Prices", "Prices at the time"));
  await changes(main, () => pick(page, "Source", /\(clamp\)$/));
  await changes(main, () => pick(page, "Basis", "Incl. suspect edges"));
});

test("Coach house: clamp gaps and group by change the statement", async ({ page }) => {
  await page.goto("/coach");
  const statement = page.getByRole("table", { name: "Coach-house statement" });
  await changes(statement, () => pick(page, "Group by", "Bill period"));
  await changes(statement, () => pick(page, "Clamp gaps", "Estimate"));
  // Put the setting back for the specs after this one.
  await changes(statement, () => pick(page, "Clamp gaps", "Leave out"));
});

test("Usage: the date range and its presets change the chart", async ({ page }) => {
  await page.goto("/usage");
  const main = page.locator("main");
  await changes(main, async () => {
    await page.getByRole("button", { name: "Date range" }).click();
    await page.getByRole("button", { name: "Last 7 days" }).click();
  });
  await changes(main, async () => {
    await page.getByRole("button", { name: "Date range" }).click();
    await page.getByLabel("From", { exact: true }).fill("2026-02-01T00:00");
    await page.getByLabel("To", { exact: true }).fill("2026-02-03T23:00");
    await page.getByRole("button", { name: "Show" }).click();
  });
});

test("a chart's Chart/Table toggle shows the table", async ({ page }) => {
  await page.goto("/costs");
  const card = page.getByRole("radiogroup", { name: "Monthly cost by plan: view" });
  await card.getByRole("radio", { name: /Table/ }).click();
  await expect(page.getByRole("table", { name: /Monthly cost by plan/ })).toBeVisible();
  await card.getByRole("radio", { name: /Chart/ }).click();
  await expect(page.getByRole("table", { name: /Monthly cost by plan/ })).toHaveCount(0);
});

test("the colour theme toggle changes the theme", async ({ page }) => {
  await page.goto("/");
  const html = page.locator("html");
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(html).toHaveClass(/\bdark\b/);
  await page.getByRole("radio", { name: "Light" }).click();
  await expect(html).not.toHaveClass(/\bdark\b/);
});

test("Export to Excel: each option changes the download", async ({ page }) => {
  await page.goto("/costs");
  await page.getByRole("button", { name: "Export to Excel" }).click();
  const dialog = page.getByRole("dialog", { name: "Export to Excel" });
  const link = dialog.getByRole("link", { name: "Download" });
  const href = () => link.getAttribute("href");
  for (const [id, value] of [
    ["#ex-layer", "raw"],
    ["#ex-basis", "cleaned"],
    ["#ex-prices", "historical"],
  ] as const) {
    const before = await href();
    await dialog.locator(id).selectOption(value);
    expect(await href()).not.toBe(before);
  }
  for (const id of ["#ex-from", "#ex-to"]) {
    const before = await href();
    await dialog.locator(id).fill("2026-02-02");
    expect(await href()).not.toBe(before);
  }
});

test("a table's filter narrows its rows", async ({ page }) => {
  await page.goto("/users");
  const table = page.getByRole("table", { name: "Users" });
  const rows = table.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  await page.getByLabel("Filter Users").fill("no-such-user-here");
  await expect(table.locator("tbody")).not.toContainText(ADMIN.username);
});

test("the Calibrated layer says it's the same as Adjusted while every factor is 1", async ({
  page,
}) => {
  const sensors = (await (await page.request.get("/api/sensors")).json()).sensors as {
    settings: { calibrationFactor: number };
  }[];
  const identity = sensors.every((s) => s.settings.calibrationFactor === 1);
  await page.goto("/usage");
  const option = page.getByLabel("Data layer").locator('option[value="calibrated"]');
  await expect(option).toHaveText(
    identity ? "Calibrated · same as Adjusted (factor 1)" : "Calibrated",
  );
  expect(identity).toBe(true);
});
