import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { forecastTrip } from "../src/test/fixtures";
import { pixelsPerCell } from "../src/forecast";
import { enterTrip, mockTrip } from "./fixtures";

interface RasterProbe {
  updates: number;
  signature: number;
  inputAt: number | null;
  timings: { total: number; untilFrame: number; frameToWrite: number }[];
  frameAt: number | null;
}

type ObservedWindow = Window & { routecastRaster?: RasterProbe };

async function observeCanvas(
  page: Page,
  width: number,
  height: number,
  measure = false,
) {
  await page.addInitScript(
    ({ width, height, measure }) => {
      const probe: RasterProbe = {
        updates: 0,
        signature: 0,
        inputAt: null,
        timings: [],
        frameAt: null,
      };
      (window as ObservedWindow).routecastRaster = probe;
      document.addEventListener(
        "keydown",
        (event) => {
          if (
            event.target instanceof HTMLInputElement &&
            event.target.type === "range"
          ) {
            probe.inputAt = performance.now();
            if (measure)
              requestAnimationFrame(() => {
                probe.frameAt = performance.now();
              });
          }
        },
        true,
      );
      const write = CanvasRenderingContext2D.prototype.putImageData;
      CanvasRenderingContext2D.prototype.putImageData = function (
        data: ImageData,
        x: number,
        y: number,
        ...dirty: [] | [number, number, number, number]
      ) {
        Reflect.apply(write, this, [data, x, y, ...dirty]);
        if (data.width === width && data.height === height) {
          probe.updates++;
          if (!measure)
            probe.signature = data.data.reduce((sum, value) => sum + value, 0);
          if (probe.inputAt !== null) {
            const writtenAt = performance.now();
            const frameAt = probe.frameAt ?? writtenAt;
            probe.timings.push({
              total: writtenAt - probe.inputAt,
              untilFrame: frameAt - probe.inputAt,
              frameToWrite: writtenAt - frameAt,
            });
            probe.inputAt = null;
            probe.frameAt = null;
          }
        }
      };
    },
    { width, height, measure },
  );
}

function rasterUpdates(page: Page) {
  return page.evaluate(
    () => (window as ObservedWindow).routecastRaster?.updates ?? 0,
  );
}

async function waitForRaster(page: Page, previous = 0) {
  await expect.poll(() => rasterUpdates(page)).toBeGreaterThan(previous);
}

test("changes layer and hour in WebGL without fetching again or changing recommendation", async ({
  page,
}) => {
  const trip = forecastTrip();
  const grid = trip.corridor!.grid;
  await observeCanvas(
    page,
    grid.columns * pixelsPerCell,
    grid.rows * pixelsPerCell,
  );
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      document.documentElement.dataset.cspViolation = event.effectiveDirective;
    });
  });
  await mockTrip(page, trip);
  const documentResponse = page.waitForResponse((response) =>
    response.request().isNavigationRequest(),
  );
  await enterTrip(page);
  if (process.env.ROUTECAST_PREVIEW === "1") {
    const headers = (await documentResponse).headers();
    expect(headers["content-security-policy"]).toContain(
      "frame-ancestors 'none'",
    );
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
  }
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.pathname.startsWith("/api/") ||
      url.hostname.includes("open-meteo.com")
    )
      requests.push(url.pathname);
  });
  await page.getByRole("button", { name: "Analyze routes" }).click();
  const titles = page.getByText(
    "Route 1 has 52.8 fewer Severe miles than Route 2.",
  );
  await expect(titles).toBeVisible();
  await waitForRaster(page);
  await expect(
    page.getByRole("link", { name: "MapTiler", exact: true }),
  ).toHaveText("MapTiler");
  const count = requests.length;
  const initial = await page.evaluate(
    () => (window as ObservedWindow).routecastRaster!.signature,
  );
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(slider).toHaveValue("0");
  await expect(
    page.getByRole("button", { name: "Previous forecast hour" }),
  ).toBeDisabled();
  await slider.press("End");
  await expect(slider).toHaveValue("48");
  await expect(
    page.getByRole("button", { name: "Next forecast hour" }),
  ).toBeDisabled();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as ObservedWindow).routecastRaster!.signature,
      ),
    )
    .not.toBe(initial);
  await page.getByRole("button", { name: "Rain" }).click();
  await expect(page.getByText("Rain · in/h", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Snow" }).click();
  await expect(page.getByText("Snow · in/h", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Weather overlay" }).click();
  await expect(page.getByText("Overlay hidden")).toBeVisible();
  await slider.press("Home");
  await expect(slider).toHaveValue("0");
  await page.getByRole("button", { name: "Weather overlay" }).click();
  await expect(titles).toBeVisible();
  expect(requests.length).toBe(count);
  expect(errors).toEqual([]);
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-csp-violation",
    /.+/,
  );
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
});

for (const long of [false, true]) {
  test(`measures forecast raster updates on a ${long ? "701-mile" : "247-mile"} fixture`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const trip = forecastTrip(long);
    const grid = trip.corridor!.grid;
    await observeCanvas(
      page,
      grid.columns * pixelsPerCell,
      grid.rows * pixelsPerCell,
      true,
    );
    await mockTrip(page, trip);
    const startedAt = performance.now();
    await enterTrip(page);
    const startToForm = await page.evaluate(() => {
      const [entry] = performance.getEntriesByType(
        "navigation",
      ) as PerformanceNavigationTiming[];
      return entry?.domContentLoadedEventEnd ?? 0;
    });
    const fixtureEntryMs = performance.now() - startedAt;
    const tripStartedAt = performance.now();
    await page.getByRole("button", { name: "Analyze routes" }).click();
    await waitForRaster(page);
    const firstRasterMs = performance.now() - tripStartedAt;
    const slider = page.getByRole("slider", { name: "Forecast hour" });
    for (let i = 0; i < 31; i++) {
      await slider.press(i % 2 ? "Home" : "End");
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as ObservedWindow).routecastRaster!.timings.length,
          ),
        )
        .toBe(i + 1);
      if (i === 0)
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestIdleCallback(() => resolve(), { timeout: 1000 }),
            ),
        );
    }
    const timings = await page.evaluate(
      () => (window as ObservedWindow).routecastRaster!.timings,
    );
    const [first, ...warm] = timings;
    const stats = (samples: number[]) => {
      const sorted = samples.sort((a, b) => a - b);
      return [(sorted[14]! + sorted[15]!) / 2, sorted[28]!, sorted[29]!].map(
        (value) => Number(value.toFixed(1)),
      );
    };
    console.log(
      JSON.stringify({
        fixtureMiles: long ? 701 : 247,
        cells: grid.cells.length,
        domContentLoadedMs: Math.round(startToForm),
        fixtureEntryMs: Math.round(fixtureEntryMs),
        analyzeToFirstRasterMs: Math.round(firstRasterMs),
        first,
        warmMedianP95MaxMs: stats(warm.map((sample) => sample.total)),
        frameWaitMedianP95MaxMs: stats(warm.map((sample) => sample.untilFrame)),
        frameToWriteMedianP95MaxMs: stats(
          warm.map((sample) => sample.frameToWrite),
        ),
      }),
    );
  });
}

test("captures the desktop and mobile workspace with clearly labelled fixture data", async ({
  page,
}) => {
  const directory = process.env.ROUTECAST_CAPTURE_DIR;
  test.skip(
    !directory,
    "Capture is requested separately from the offline suite.",
  );
  if (!directory) return;
  test.setTimeout(60000);
  await mkdir(directory, { recursive: true });
  await page.clock.setFixedTime(new Date("2026-12-12T13:30:00Z"));
  await page.setViewportSize({ width: 1440, height: 900 });
  const trip = forecastTrip();
  const grid = trip.corridor!.grid;
  const live = process.env.ROUTECAST_LIVE_BASEMAP === "1";
  let styleLoaded = false;
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (
      url.hostname === "api.maptiler.com" &&
      url.pathname.endsWith("style.json") &&
      response.ok()
    ) {
      styleLoaded = true;
    }
  });
  await observeCanvas(
    page,
    grid.columns * pixelsPerCell,
    grid.rows * pixelsPerCell,
  );
  await mockTrip(page, trip);
  await enterTrip(page);
  await page.getByRole("button", { name: "Analyze routes" }).click();
  await waitForRaster(page);
  if (live) {
    await expect.poll(() => styleLoaded).toBe(true);
    await page.waitForTimeout(750);
  }
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  const initialRaster = await rasterUpdates(page);
  await slider.press("End");
  await waitForRaster(page, initialRaster);
  await page.evaluate((live) => {
    const label = document.querySelector(".workspace-label");
    if (label)
      label.textContent = live
        ? "Fixture trip · Live basemap"
        : "Fixture trip · Offline basemap";
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
  }, live);
  await page.mouse.move(20, 20);
  await page.screenshot({
    path: join(directory, "routecast-desktop.png"),
    animations: "disabled",
  });
  const windRaster = await rasterUpdates(page);
  await page.getByRole("button", { name: "Rain" }).click();
  await waitForRaster(page, windRaster);
  await page
    .getByRole("combobox", { name: "Inspect checkpoint" })
    .selectOption("2");
  await expect(
    page.getByRole("heading", { name: "Checkpoint 3" }),
  ).toBeVisible();
  await page.screenshot({
    path: join(directory, "routecast-checkpoint.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Close checkpoint details" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    const label = document.querySelector<HTMLElement>(".workspace-label");
    if (label) {
      label.textContent = "Fixture trip";
      label.style.display = "inline";
    }
  });
  await page.getByRole("button", { name: "Fit all routes" }).click();
  await expect(
    page.getByRole("slider", { name: "Forecast hour" }),
  ).toBeVisible();
  await page.screenshot({
    path: join(directory, "routecast-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
});
