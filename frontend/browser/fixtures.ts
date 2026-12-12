import type { Page } from "@playwright/test";
import type { Analysis } from "../src/api";
import {
  destination,
  fixtureAnalysis,
  offlineStyle,
  origin,
} from "../src/test/fixtures";

export async function mockTrip(
  page: Page,
  analysis: Analysis = fixtureAnalysis(),
  analyzeDelayMs = 0,
) {
  if (process.env.ROUTECAST_LIVE_BASEMAP !== "1") {
    await page.route("https://api.maptiler.com/**", async (route) => {
      if (new URL(route.request().url()).pathname.endsWith("style.json")) {
        await route.fulfill({
          json: offlineStyle,
          headers: { "Access-Control-Allow-Origin": "*" },
        });
      } else {
        await route.fulfill({
          status: 204,
          headers: { "Access-Control-Allow-Origin": "*" },
        });
      }
    });
  }
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/health/"))
      return route.fulfill({ json: { status: "ok" } });
    if (url.pathname.endsWith("/suggestions/")) {
      const value = url.searchParams.get("q") ?? "";
      const match = value.toLowerCase().startsWith("pitt")
        ? destination
        : origin;
      return route.fulfill({
        json: { suggestions: [{ id: match.id, label: match.label }] },
      });
    }
    if (url.pathname.endsWith("/location/")) {
      return route.fulfill({
        json: origin,
        headers: {
          "Set-Cookie": "csrftoken=testcsrftoken; Path=/; SameSite=Lax",
        },
      });
    }
    if (url.pathname.endsWith("/analyze/")) {
      if (analyzeDelayMs)
        await new Promise((resolve) => setTimeout(resolve, analyzeDelayMs));
      return route.fulfill({ json: analysis });
    }
    return route.fulfill({ status: 404, json: {} });
  });
}

export async function enterTrip(page: Page) {
  await page.goto("/");
  const origin = page.getByRole("combobox", { name: "Origin" });
  await origin.fill("Baltim");
  await page.getByRole("option", { name: /Baltimore/ }).waitFor();
  await origin.press("ArrowDown");
  await origin.press("Enter");
  await page.getByText(/Local time in New York/).waitFor();
  const destination = page.getByRole("combobox", { name: "Destination" });
  await destination.fill("Pitt");
  await page.getByRole("option", { name: /Pittsburgh/ }).click();
}
