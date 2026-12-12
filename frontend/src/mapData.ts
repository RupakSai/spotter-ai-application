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

function routeVertices(route: TruckRoute): Position[] {
  return route.geometry.type === "LineString"
    ? route.geometry.coordinates
    : route.geometry.coordinates.flat();
}

function sample(points: Position[], count: number) {
  if (points.length <= count) return points;
  const step = (points.length - 1) / (count - 1);
  return Array.from(
    { length: count },
    (_, index) => points[Math.round(index * step)]!,
  );
}

function separation(a: Position, b: Position) {
  const latitude = ((a[1]! + b[1]!) / 2) * (Math.PI / 180);
  const x = (a[0]! - b[0]!) * Math.cos(latitude);
  const y = a[1]! - b[1]!;
  return x * x + y * y;
}

/**
 * Picks one point per route for its map callout: inside the middle half of
 * the route and as far as possible from other routes and earlier callouts,
 * so overlapping alternatives keep a readable, distinct label.
 */
export function calloutAnchors(routes: TruckRoute[]) {
  const shapes = routes.map((route) => sample(routeVertices(route), 160));
  const chosen: Position[] = [];
  return routes.map((route, index) => {
    const own = shapes[index]!;
    const others = shapes.filter((_, other) => other !== index).flat();
    const start = Math.floor(own.length * 0.25);
    const end = Math.max(start + 1, Math.ceil(own.length * 0.75));
    let best = own[Math.floor(own.length / 2)] ?? [0, 0];
    let bestScore = -1;
    for (const point of own.slice(start, end)) {
      const nearestRoute = others.length
        ? Math.min(...others.map((other) => separation(point, other)))
        : 1;
      const nearestLabel = chosen.length
        ? Math.min(...chosen.map((label) => separation(point, label)))
        : 1;
      const score = Math.min(nearestRoute, nearestLabel * 0.6);
      if (score > bestScore) {
        bestScore = score;
        best = point;
      }
    }
    chosen.push(best);
    return { route: route.id, coordinates: best as [number, number] };
  });
}
