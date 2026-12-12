import type {
  FeatureCollection,
  LineString,
  Point as GeoPoint,
  Position,
} from "geojson";
import type { Checkpoint, TruckRoute } from "./api";
import { riskStyles } from "./trip";

function append(points: Position[], point: Position) {
  const last = points.at(-1);
  if (!last || last[0] !== point[0] || last[1] !== point[1]) points.push(point);
}

export function segmentLines(
  route: TruckRoute,
  start: Checkpoint,
  end: Checkpoint,
): Position[][] {
  const geometry =
    route.geometry.type === "LineString"
      ? [route.geometry.coordinates]
      : route.geometry.coordinates;
  const from = start.geometryRef;
  const to = end.geometryRef;
  const lines: Position[][] = [];
  for (let line = from.line; line <= to.line; line++) {
    const vertices = geometry[line];
    if (!vertices) continue;
    const points: Position[] = [];
    if (line === from.line) append(points, start.coordinates);
    const stop = line === to.line ? to.vertex + 1 : undefined;
    for (const vertex of vertices.slice(
      line === from.line ? from.vertex + 1 : 0,
      stop,
    )) {
      append(points, vertex);
    }
    if (line === to.line) append(points, end.coordinates);
    if (points.length > 1) lines.push(points);
  }
  return lines;
}

export function routeFeatures(routes: TruckRoute[]) {
  const lines: FeatureCollection<LineString> = {
    type: "FeatureCollection",
    features: [],
  };
  const points: FeatureCollection<GeoPoint> = {
    type: "FeatureCollection",
    features: [],
  };
  for (const route of routes) {
    for (const segment of route.riskSegments) {
      const start = route.checkpoints[segment.fromCheckpoint];
      const end = route.checkpoints[segment.toCheckpoint];
      if (!start || !end) continue;
      for (const coordinates of segmentLines(route, start, end)) {
        lines.features.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates },
          properties: {
            route: route.id,
            color: riskStyles[segment.risk].color,
          },
        });
      }
    }
    route.checkpoints.forEach((point, index) => {
      const endpoint =
        index === 0
          ? "origin"
          : index === route.checkpoints.length - 1
            ? "destination"
            : "";
      points.features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: point.coordinates },
        properties: {
          route: route.id,
          index,
          endpoint,
          color: riskStyles[point.risk].color,
        },
      });
    });
  }
  return { lines, points };
}
