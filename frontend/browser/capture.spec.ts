import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { fixtureAnalysis, forecastTrip } from "../src/test/fixtures";
import { enterTrip, mockTrip } from "./fixtures";

// Visual review captures with deterministic fixture data. Run with
// ROUTECAST_CAPTURE_DIR set; the offline suite skips this file.
const directory = process.env.ROUTECAST_CAPTURE_DIR ?? "";
test.skip(
  !directory,
  "Capture is requested separately from the offline suite.",
);

async function shot(page: Page, name: string) {
  await mkdir(directory, { recursive: true });
  await page.mouse.move(2, 2);
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(directory, `${name}.png`) });
}

async function analyze(page: Page) {
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(page.getByText("Recommended route").first()).toBeVisible();
}

for (const [width, height] of [
  [1440, 900],
  [1920, 1080],
  [1280, 720],
  [768, 1024],
  [390, 844],
] as const) {
  test(`captures ${width}x${height}`, async ({ page }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width, height });
    await mockTrip(page, forecastTrip(), 1500);
    await page.goto("/");
    // A frozen clock stalls the first basemap frame, so capture it first.
    await page.waitForLoadState("networkidle");
    // Nudge one software-rendered frame after the tiles arrive.
    await page.setViewportSize({ width, height: height - 1 });
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(2500);
    await shot(page, `${width}-01-initial`);
    await page.clock.setFixedTime(new Date("2026-12-12T13:30:00Z"));
    const origin = page.getByRole("combobox", { name: "Origin" });
    await origin.fill("Baltim");
    await page.getByRole("option", { name: /Baltimore/ }).waitFor();
    await shot(page, `${width}-02-autocomplete`);
    await origin.press("ArrowDown");
    await origin.press("Enter");
    await page.getByText(/Local time in New York/).waitFor();
    const destination = page.getByRole("combobox", { name: "Destination" });
    await destination.fill("Pitt");
    await page.getByRole("option", { name: /Pittsburgh/ }).click();
    await shot(page, `${width}-03-filled`);
    await page.getByRole("button", { name: "Compare routes" }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(directory, `${width}-04-loading.png`) });
    await expect(page.getByText("Recommended route").first()).toBeVisible();
    await shot(page, `${width}-05-results`);
    await page.getByRole("button", { name: /^Route 2/ }).click();
    await shot(page, `${width}-06-route2`);
    await page.getByRole("button", { name: /Miles/ }).first().click();
    await shot(page, `${width}-07-checkpoint`);
    await page
      .getByRole("button", { name: "Close checkpoint details" })
      .click();
    await page.getByRole("button", { name: "Rain", exact: true }).click();
    const slider = page.getByRole("slider", { name: "Forecast hour" });
    for (let i = 0; i < 30; i++) await slider.press("ArrowRight");
    await shot(page, `${width}-08-weather`);
    if (width < 900) {
      await page.getByRole("button", { name: "Expand panel" }).click();
      await shot(page, `${width}-09-sheet-full`);
    }
  });
}

test("captures error and empty states", async ({ page }) => {
  test.setTimeout(60000);
  await page.clock.setFixedTime(new Date("2026-12-12T13:30:00Z"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockTrip(page, fixtureAnalysis(2, false));
  await page.route(
    "**/api/routes/analyze/",
    (route) => route.abort("internetdisconnected"),
    { times: 1 },
  );
  await enterTrip(page);
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await shot(page, "error-network");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("No eligible recommendation")).toBeVisible();
  await shot(page, "no-eligible");
  await page.getByRole("button", { name: /^Route 2/ }).click();
  await page.getByRole("button", { name: "Edit trip" }).click();
  await page
    .getByRole("button", { name: "Compare routes" })
    .waitFor({ state: "detached" })
    .catch(() => undefined);
  await shot(page, "edit-trip");
  void analyze;
});
