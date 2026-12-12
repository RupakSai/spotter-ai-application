import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { enterTrip, mockTrip } from "./fixtures";
import { fixtureAnalysis, forecastTrip } from "../src/test/fixtures";

test("plans a trip by keyboard, compares real options, zooms the map and inspects a checkpoint", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  await mockTrip(page);
  await enterTrip(page);
  await page.getByText("10 mi", { exact: true }).click();
  const responsePromise = page.waitForResponse("**/api/routes/analyze/");
  await page.getByRole("button", { name: "Analyze routes" }).click();
  const response = await responsePromise;
  const submitted = new URLSearchParams(response.request().postData() ?? "");
  expect(submitted.get("spacingMiles")).toBe("10");
  expect(submitted.get("departureAt")).toMatch(/Z$/);
  await expect(
    page.getByText("Recommended route", { exact: true }),
  ).toBeVisible();
  const map = page.getByRole("region", { name: "Interactive route map" });
  await expect(map.locator("canvas")).toBeVisible();
  const canvasBounds = await map.locator("canvas").boundingBox();
  expect(canvasBounds?.height).toBeGreaterThan(300);
  await map.getByRole("button", { name: "Zoom in" }).click();
  await map.getByRole("button", { name: "Fit all routes" }).click();
  await page.getByRole("button", { name: /Route 3/ }).click();
  await expect(page.getByRole("button", { name: /Route 3/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page
    .getByRole("combobox", { name: "Inspect checkpoint" })
    .selectOption("2");
  await expect(
    page.getByRole("heading", { name: "Checkpoint 3" }),
  ).toBeVisible();
  await expect(
    map.getByText("Unavailable", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Critical truck restriction", { exact: false }),
  ).toBeVisible();
  await map.getByRole("button", { name: "Close checkpoint details" }).click();
  expect(errors).toEqual([]);
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
});

test("explains all-ineligible results and fewer alternatives", async ({
  page,
}) => {
  await mockTrip(page, fixtureAnalysis(2, false));
  await enterTrip(page);
  await page.getByRole("button", { name: "Analyze routes" }).click();
  await expect(page.getByText("No eligible recommendation")).toBeVisible();
  await expect(
    page.getByText("Only 2 of 3 route options are available."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Route 3/ })).toHaveCount(0);
});

test("recovers from a network interruption and refresh resets the in-memory trip", async ({
  page,
}) => {
  await mockTrip(page, forecastTrip());
  await page.route(
    "**/api/routes/analyze/",
    (route) => route.abort("internetdisconnected"),
    { times: 1 },
  );
  await enterTrip(page);
  await page.getByRole("button", { name: "Analyze routes" }).click();
  await expect(page.getByRole("alert")).toHaveText(/could not be reached/);
  await page.getByRole("button", { name: "Retry analysis" }).click();
  await expect(
    page.getByText("Recommended route", { exact: true }),
  ).toBeVisible();
  await page.getByRole("slider", { name: "Forecast hour" }).press("End");
  await page.reload();
  await expect(page.getByText("No routes to compare")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Origin" })).toHaveValue("");
  await expect(page.getByRole("slider")).toHaveCount(0);
});

test("works with touch and reflows at the 320 CSS-pixel zoom equivalent", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 320, height: 720 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const page = await context.newPage();
    await mockTrip(page, forecastTrip());
    await enterTrip(page);
    await page.getByRole("button", { name: "Analyze routes" }).tap();
    await page.getByRole("button", { name: "Next forecast hour" }).tap();
    await expect(page.getByRole("slider")).toHaveValue("1");
    await page.getByRole("button", { name: /Route 3/ }).tap();
    await page
      .getByRole("combobox", { name: "Inspect checkpoint" })
      .selectOption("2");
    await expect(
      page.getByRole("heading", { name: "Checkpoint 3" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    const audit = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(audit.violations).toEqual([]);
  } finally {
    await context.close();
  }
});

for (const [width, height] of [
  [1920, 1080],
  [1440, 900],
  [1280, 720],
  [768, 1024],
  [390, 844],
] as const) {
  test(`trip workspace is usable at ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mockTrip(page, forecastTrip());
    await enterTrip(page);
    await page.getByRole("button", { name: "Analyze routes" }).click();
    await expect(
      page.getByText("Recommended route", { exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Interactive route map" })
        .locator("canvas"),
    ).toBeVisible();
    const canvasBounds = await page.locator(".map-canvas canvas").boundingBox();
    expect(canvasBounds?.height).toBeGreaterThan(300);
    const nextHour = page.getByRole("button", { name: "Next forecast hour" });
    await nextHour.click();
    const slider = page.getByRole("slider", { name: "Forecast hour" });
    await expect(slider).toHaveValue("1");
    const sliderBounds = await slider.boundingBox();
    expect(sliderBounds?.width).toBeGreaterThan(70);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  });
}
