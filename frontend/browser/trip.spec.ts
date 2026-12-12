import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { enterTrip, mockTrip } from "./fixtures";
import { fixtureAnalysis, forecastTrip } from "../src/test/fixtures";

test("an address outage keeps the mobile departure and spacing controls usable at 403 × 696", async ({
  page,
}) => {
  await page.setViewportSize({ width: 403, height: 696 });
  await mockTrip(page);
  await page.route(/\/api\/geocoding\/suggestions\//, (route) =>
    route.fulfill({
      status: 503,
      headers: { "Retry-After": "120" },
      json: { error: { code: "provider_budget_exhausted" } },
    }),
  );
  await page.goto("/");
  await page
    .getByRole("combobox", { name: "Destination", exact: true })
    .fill("Dallas");
  const status = page.getByText(
    /Address suggestions are temporarily unavailable/,
  );
  await expect(status).toContainText("Try again in about 2 minutes");
  await expect(
    page.getByRole("button", { name: "Retry destination suggestions" }),
  ).toBeDisabled();
  const date = page.getByLabel("Date", { exact: true });
  const noticeBounds = await status.boundingBox();
  const dateBounds = await date.boundingBox();
  expect((noticeBounds?.y ?? -1) + (noticeBounds?.height ?? 0)).toBeLessThan(
    dateBounds?.y ?? -1,
  );
  const interval = page.getByRole("radio", { name: "50 mi" });
  await interval.check();
  await expect(interval).toBeChecked();
  const footer = await page
    .getByRole("button", { name: "Compare routes" })
    .boundingBox();
  const controlBounds = await page
    .getByText("50 mi", { exact: true })
    .boundingBox();
  expect((controlBounds?.y ?? 0) + (controlBounds?.height ?? 0)).toBeLessThan(
    footer?.y ?? 0,
  );
});

test("plans a trip by keyboard, compares real options, zooms the map and inspects a checkpoint", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  await mockTrip(page);
  await enterTrip(page);
  await page.getByRole("radio", { name: "10 mi" }).check();
  const responsePromise = page.waitForResponse("**/api/routes/analyze/");
  await page.getByRole("button", { name: "Compare routes" }).click();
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
  await map.getByRole("button", { name: "Show whole trip" }).click();
  // Selecting a route from its map callout updates the comparison list.
  await map.locator(".route-callout", { hasText: "Route 2" }).click();
  await expect(page.getByRole("button", { name: /^Route 2/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: /^Route 3/ }).click();
  await expect(page.getByRole("button", { name: /^Route 3/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByText("All checkpoints").click();
  await page.getByRole("button", { name: /^Checkpoint 2(?!\d)/ }).click();
  const card = map.getByRole("region", { name: "Checkpoint details" });
  await expect(
    card.getByRole("heading", { name: "Checkpoint 2" }),
  ).toBeFocused();
  await expect(card.getByText("Unavailable", { exact: true })).toHaveCount(2);
  await card.getByRole("button", { name: "Next checkpoint" }).click();
  await expect(
    card.getByRole("heading", { name: "Checkpoint 3" }),
  ).toBeVisible();
  await card.getByRole("button", { name: "Previous checkpoint" }).click();
  await expect(
    card.getByRole("heading", { name: "Checkpoint 2" }),
  ).toBeVisible();
  await expect(page.getByText("Truck restriction on this route")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: /^Checkpoint 2(?!\d)/ }).click();
  await map.getByRole("button", { name: "Close checkpoint details" }).click();
  expect(errors).toEqual([]);
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
});

test("falls back to the plain basemap and still draws the trip", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mockTrip(page);
  // Registered last, so it wins over the offline style from mockTrip.
  await page.route("https://api.maptiler.com/**", (route) =>
    route.fulfill({
      status: 503,
      headers: { "Access-Control-Allow-Origin": "*" },
    }),
  );
  await enterTrip(page);
  await expect(page.getByText("Basemap temporarily unavailable")).toBeVisible();
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(
    page.getByText("Recommended route", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".route-callout.is-recommended")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("explains all-ineligible results and fewer alternatives", async ({
  page,
}) => {
  await mockTrip(page, fixtureAnalysis(2, false));
  await enterTrip(page);
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(page.getByText("No eligible recommendation")).toBeVisible();
  await expect(page.getByText("No route qualifies right now")).toBeVisible();
  await expect(
    page.getByText("Only 2 of 3 route options are available."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Route 3/ })).toHaveCount(0);
  await expect(page.locator(".route-callout.is-recommended")).toHaveCount(0);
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
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(page.getByRole("alert")).toHaveText(/couldn’t be reached/);
  await expect(page.getByRole("combobox", { name: "Origin" })).toHaveValue(
    /Baltimore/,
  );
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByText("Recommended route", { exact: true }),
  ).toBeVisible();
  await page.getByRole("slider", { name: "Forecast hour" }).press("End");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Plan a trip" }),
  ).toBeVisible();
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
    await page.getByRole("button", { name: "Compare routes" }).tap();
    const sheet = page.getByRole("region", { name: "Trip results" });
    await expect(sheet).toHaveAttribute("data-snap", "half");
    await page.getByRole("button", { name: "Next forecast hour" }).tap();
    await expect(page.getByRole("slider")).toHaveValue("1");
    await page.getByRole("button", { name: "Expand panel" }).tap();
    await expect(sheet).toHaveAttribute("data-snap", "full");
    await page.getByRole("button", { name: /^Route 3/ }).tap();
    await page.getByText("All checkpoints").tap();
    await page.getByRole("button", { name: /^Checkpoint 2(?!\d)/ }).tap();
    await expect(sheet).toHaveAttribute("data-snap", "peek");
    await expect(
      page.getByRole("heading", { name: "Checkpoint 2" }),
    ).toBeVisible();
    // Once the sheet settles, the checkpoint card sits fully above it.
    await expect
      .poll(async () => {
        const card = await page
          .getByRole("region", { name: "Checkpoint details" })
          .boundingBox();
        const peek = await sheet.boundingBox();
        return (peek?.y ?? 0) - (card?.y ?? 0) - (card?.height ?? 0);
      })
      .toBeGreaterThanOrEqual(0);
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
    await page.getByRole("button", { name: "Compare routes" }).click();
    await expect(
      page.getByText("Recommended route", { exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Interactive route map" })
        .locator("canvas"),
    ).toBeVisible();
    // After panels settle, the trip is fitted into the uncovered map area:
    // the recommended route's callout is not hidden behind any of them.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const callout = document
            .querySelector(".route-callout.is-recommended")
            ?.getBoundingClientRect();
          if (!callout) return "missing";
          const x = callout.left + callout.width / 2;
          const y = callout.top + callout.height / 2;
          return [
            ...document.querySelectorAll<HTMLElement>("[data-map-edge]"),
          ].some((element) => {
            const cover = element.getBoundingClientRect();
            return (
              x > cover.left &&
              x < cover.right &&
              y > cover.top &&
              y < cover.bottom
            );
          })
            ? "covered"
            : "visible";
        }),
      )
      .toBe("visible");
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

test("respects reduced motion and shows a visible keyboard focus", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockTrip(page, forecastTrip());
  await enterTrip(page);
  await page.getByRole("combobox", { name: "Destination" }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const focused = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const style = getComputedStyle(element);
    return {
      name: element.getAttribute("aria-label"),
      outline: style.outlineStyle,
      width: parseFloat(style.outlineWidth),
    };
  });
  expect(focused.name).toBe("Swap origin and destination");
  expect(focused.outline).toBe("solid");
  expect(focused.width).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(
    page.getByText("Recommended route", { exact: true }),
  ).toBeVisible();
  const motion = await page.evaluate(() => ({
    results: parseFloat(
      getComputedStyle(document.querySelector(".results")!).animationDuration,
    ),
    route: parseFloat(
      getComputedStyle(document.querySelector(".route-option")!)
        .transitionDuration,
    ),
  }));
  expect(motion.results).toBeLessThan(0.001);
  expect(motion.route).toBeLessThan(0.001);
});
