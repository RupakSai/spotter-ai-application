import { expect, it } from "vitest";
import type { ForecastCorridor } from "./api";
import {
  boundedHour,
  coverageCells,
  forecastTime,
  interpolateIntensity,
  renderForecastPixels,
} from "./forecast";
import { corridorFixture } from "./test/fixtures";

it("selects 49 bounded timestamps and crosses UTC days without local browser math", () => {
  const anchor = "2026-12-12T23:00:00Z";
  expect(forecastTime(anchor, 0)).toBe("2026-12-12T23:00:00.000Z");
  expect(forecastTime(anchor, 48)).toBe("2026-12-14T23:00:00.000Z");
  expect(boundedHour(-5)).toBe(0);
  expect(boundedHour(200)).toBe(48);
  expect(boundedHour(NaN)).toBe(0);
  expect(corridorFixture().frames).toHaveLength(49);
});

const grid: ForecastCorridor["grid"] = {
  bounds: [-80, 39, -79, 40],
  columns: 2,
  rows: 1,
  spacingKm: 24,
  mask: [],
  cells: [[0, 0, 0, 1, 2, 3]],
};

it("interpolates physical intensity and duplicate cells do not amplify colour", () => {
  expect(interpolateIntensity([0, 10, 20, 30], 0.5, 0.5)).toBe(15);
  const frame = [20, 40, 20, 40];
  const base = renderForecastPixels(grid, frame, "wind");
  const repeated = renderForecastPixels(
    { ...grid, cells: [...grid.cells, ...grid.cells] },
    frame,
    "wind",
  );
  expect(repeated.pixels).toEqual(base.pixels);
  expect(base.pixels[3]).toBeGreaterThan(45);
  expect(base.pixels[11 * 4 + 3]).toBeGreaterThan(base.pixels[3]!);
  expect(base.pixels[12 * 4 + 3]).toBe(0);
});

it("distinguishes uncovered area, missing sites, zero intensity and saturated values", () => {
  expect(coverageCells(grid, [0, 0, 0, null])).toBe(0);
  expect(coverageCells(grid, [0, 0, 0, 0])).toBe(1);
  const missing = renderForecastPixels(grid, [0, 0, null, 0], "rain");
  const dry = renderForecastPixels(grid, [0, 0, 0, 0], "rain");
  const wet = renderForecastPixels(grid, [1, 1, 1, 1], "rain");
  const extreme = renderForecastPixels(grid, [100, 100, 100, 100], "rain");
  expect(missing.pixels.slice(0, 4)).not.toEqual(dry.pixels.slice(0, 4));
  expect(wet.pixels).toEqual(extreme.pixels);
  expect(dry.pixels[3]).toBeGreaterThan(0);
  expect(missing.pixels[3]).not.toEqual(missing.pixels[15]);
});
