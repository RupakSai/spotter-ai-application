import { expect, it } from "vitest";
import { routeFeatures, segmentLines } from "./mapData";
import { fixtureAnalysis } from "./test/fixtures";

it("slices shared road geometry at checkpoint anchors and retains route ownership", () => {
  const data = fixtureAnalysis();
  const route = data.routes[0]!;
  const pieces = segmentLines(
    route,
    route.checkpoints[0]!,
    route.checkpoints[2]!,
  );
  const result = routeFeatures(data.routes);
  expect(pieces).toEqual([route.geometry.coordinates.slice(0, 3)]);
  expect(result.lines.features).toHaveLength(15);
  expect(
    result.points.features.filter(
      (point) => point.properties?.endpoint === "origin",
    ),
  ).toHaveLength(3);
  expect(
    new Set(result.lines.features.map((feature) => feature.properties?.route))
      .size,
  ).toBe(3);
});

it("clips interior edge anchors and preserves MultiLineString seams", () => {
  const route = fixtureAnalysis().routes[0]!;
  route.geometry = {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [2, 1],
      ],
      [
        [3, 2],
        [4, 2],
        [5, 3],
      ],
    ],
  };
  const start = {
    ...route.checkpoints[0]!,
    coordinates: [0.5, 0] as [number, number],
    geometryRef: { line: 0, vertex: 0 },
  };
  const end = {
    ...route.checkpoints[1]!,
    coordinates: [4.5, 2.5] as [number, number],
    geometryRef: { line: 1, vertex: 1 },
  };
  expect(segmentLines(route, start, end)).toEqual([
    [
      [0.5, 0],
      [1, 0],
      [2, 1],
    ],
    [
      [3, 2],
      [4, 2],
      [4.5, 2.5],
    ],
  ]);
});
