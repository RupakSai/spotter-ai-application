import type {
  Analysis,
  Checkpoint,
  Location,
  Point,
  Risk,
  TruckRoute,
} from "../api";
import { risks } from "../trip";

export const origin: Location = {
  id: "fixture:baltimore",
  label: "Baltimore, MD, USA",
  coordinates: [-76.6122, 39.2904],
};
export const destination: Location = {
  id: "fixture:pittsburgh",
  label: "Pittsburgh, PA, USA",
  coordinates: [-79.9959, 40.4406],
};

const via: Point[][] = [
  [
    origin.coordinates,
    [-77.36, 39.41],
    [-77.72, 39.63],
    [-78.76, 39.65],
    [-79.16, 40.09],
    destination.coordinates,
  ],
  [
    origin.coordinates,
    [-76.84, 39.77],
    [-77.22, 40.24],
    [-78.02, 40.46],
    [-79.12, 40.53],
    destination.coordinates,
  ],
  [
    origin.coordinates,
    [-77.36, 39.41],
    [-78.17, 39.94],
    [-78.7, 40.2],
    [-79.48, 40.34],
    destination.coordinates,
  ],
];

export function fixtureAnalysis(count = 3, eligible = true): Analysis {
  const severity: Risk[][] = [
    ["low", "moderate", "moderate", "high", "low"],
    ["low", "high", "severe", "high", "moderate"],
    ["moderate", "high", "unknown", "severe", "no_travel"],
  ];
  const anchor = Date.parse("2026-12-12T14:00:00Z");
  const routes: TruckRoute[] = via.slice(0, count).map((coordinates, index) => {
    const risk = severity[index]!;
    const distanceM = 398000 + index * 26700;
    const durationS = 14300 + index * 1100;
    const milesByRisk = Object.fromEntries(
      risks.map((band) => [
        band,
        (risk.filter((level) => level === band).length * distanceM) /
          (risk.length * 1609.344),
      ]),
    ) as Record<Risk, number>;
    const checkpoints: Checkpoint[] = coordinates.map((point, vertex) => {
      const level = risk[Math.min(vertex, 4)]!;
      return {
        coordinates: point,
        distanceM: (distanceM * vertex) / 5,
        eta: new Date(anchor + (durationS * 1000 * vertex) / 5).toISOString(),
        etaQuality:
          vertex === 2
            ? "section"
            : vertex === 0 || vertex === 5
              ? "scheduled"
              : "span",
        etaWindow:
          vertex === 2
            ? {
                earliestAt: "2026-12-12T15:29:00Z",
                latestAt: "2026-12-12T15:57:00Z",
              }
            : null,
        geometryRef: { line: 0, vertex },
        risk: level,
        riskExplanation:
          level === "unknown"
            ? "Some forecast measurements are missing for this arrival."
            : "Route risk reflects wind speed and rainfall at arrival.",
        weather: {
          available: level !== "unknown",
          status: level === "unknown" ? "weather_partial" : "available",
          windMph:
            level === "unknown"
              ? null
              : ([16, 25, 38, 48, 67][risks.indexOf(level)] ?? 21),
          rainInPerHour: index === 0 ? 0.08 : 0.36,
          snowInPerHour: level === "unknown" ? null : 0,
          retrievedAt: new Date(anchor).toISOString(),
        },
      };
    });
    return {
      id: `route-${index + 1}`,
      geometry: { type: "LineString", coordinates },
      distanceM,
      durationS,
      arrivalAt: checkpoints.at(-1)!.eta,
      checkpoints,
      riskSegments: risk.map((level, fromCheckpoint) => ({
        fromCheckpoint,
        toCheckpoint: fromCheckpoint + 1,
        risk: level,
      })),
      eligibility: {
        eligible: eligible && index < 2,
        reasons:
          index === 2
            ? ["insufficient_weather_coverage", "critical_routing_notice"]
            : !eligible
              ? ["no_travel"]
              : [],
      },
      notices:
        index === 2
          ? [{ code: "violatedVehicleRestriction", severity: "critical" }]
          : [],
      riskSummary: {
        milesByRisk,
        averageRisk: risk.includes("unknown")
          ? null
          : risk.reduce((sum, level) => sum + risks.indexOf(level), 0) /
            risk.length,
        weatherCoveragePercent:
          (100 * risk.filter((level) => level !== "unknown").length) /
          risk.length,
      },
    };
  });
  return {
    routes,
    generatedAt: new Date(anchor).toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    requestedRouteCount: 3,
    corridor: null,
    recommendation: eligible
      ? {
          routeId: "route-1",
          reason: "fewest_severe_miles",
          explanation: "Route 1 has 52.8 fewer Severe miles than Route 2.",
        }
      : {
          routeId: null,
          reason: "no_eligible_routes",
          explanation:
            "No option qualifies. Exclusions include No Travel conditions and critical truck restrictions.",
        },
    warnings: [
      ...(count < 3
        ? [
            {
              code: "fewer_routes_available",
              message: `Only ${count} of 3 route options are available.`,
            },
          ]
        : []),
    ],
  };
}

export const offlineStyle = {
  version: 8,
  sources: {},
  layers: [
    {
      id: "background",
      type: "background",
      paint: { "background-color": "#e1e8ee" },
    },
  ],
};

export function corridorFixture(
  long = false,
): NonNullable<Analysis["corridor"]> {
  const columns = long ? 22 : 12;
  const rows = long ? 8 : 6;
  // Each pair bounds the rows touched by the Baltimore–Pittsburgh fixture mask.
  const shortRows = [
    [1, 2],
    [0, 2],
    [0, 3],
    [0, 3],
    [0, 4],
    [0, 4],
    [0, 4],
    [0, 4],
    [1, 4],
    [1, 5],
    [2, 5],
    [4, 5],
  ] as const;
  const positions = new Map<string, number>();
  const cells: NonNullable<Analysis["corridor"]>["grid"]["cells"] = [];
  function index(x: number, y: number) {
    const key = `${x},${y}`;
    const known = positions.get(key);
    if (known !== undefined) return known;
    const next = positions.size;
    positions.set(key, next);
    return next;
  }
  for (let x = 0; x < columns; x++) {
    const center = 1.5 + (x / columns) * (rows - 3);
    const [first, last] = long
      ? [Math.ceil(center - 0.85), Math.floor(center + 0.85)]
      : shortRows[x]!;
    for (let y = first; y <= last; y++) {
      cells.push([
        x,
        y,
        index(x, y),
        index(x + 1, y),
        index(x, y + 1),
        index(x + 1, y + 1),
      ]);
    }
  }
  const nodes = [...positions.keys()].map((key) => key.split(",").map(Number));
  return {
    anchorAt: "2026-12-12T14:00:00Z",
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    siteCount: positions.size,
    grid: {
      columns,
      rows,
      bounds: long ? [-98, 31.9, -85.8, 37.8] : [-80.7, 38.9, -76.05, 41.0],
      spacingKm: long ? 49 : 24,
      cells,
      mask: long
        ? [
            [
              [0, 1.4],
              [0.6, 0.4],
              [columns * 0.36, rows * 0.27],
              [columns - 0.2, rows - 2.7],
              [columns, rows - 1.6],
              [columns - 0.6, rows - 0.65],
              [columns * 0.4, rows * 0.62],
              [0.5, 2.9],
              [0, 2.5],
              [0, 1.4],
            ],
          ]
        : [
            [
              [0.95, 1.45],
              [1.3, 1],
              [3.5, 0.65],
              [6.9, 0.95],
              [9.3, 1.64],
              [10.45, 3.5],
              [11.1, 4.85],
              [10.85, 5.55],
              [9.8, 5.35],
              [5.1, 4.2],
              [2.95, 3.35],
              [1.3, 2.3],
              [0.95, 1.45],
            ],
          ],
    },
    frames: Array.from({ length: 49 }, (_, hour) => ({
      wind: nodes.map(([x = 0, y = 0]) =>
        x === 0 && y < 2 ? null : 10 + x * 1.7 + hour / 2,
      ),
      rain: nodes.map(([x = 0, y = 0]) =>
        x === 0 && y < 2 ? null : Math.max(0, (x - y + hour / 5) / columns),
      ),
      snow: nodes.map(([x = 0, y = 0]) =>
        y < 2 ? 0.7 + hour / 60 + x / 20 : 0,
      ),
    })),
  };
}

export function forecastTrip(long = false): Analysis {
  const trip = fixtureAnalysis();
  if (long) {
    const baseline: Point[] = [
      [-97.13, 32.74],
      [-94.08, 33.43],
      [-92.29, 34.74],
      [-90.05, 35.15],
      [-87.03, 35.79],
      [-86.78, 36.16],
    ];
    trip.routes.forEach((route, routeIndex) => {
      const shape = baseline.map(([lon, lat], index): Point => [
        lon,
        index > 0 && index < 5 ? lat + 0.22 * routeIndex : lat,
      ]);
      route.geometry = { type: "LineString", coordinates: shape };
      route.checkpoints = route.checkpoints.map((point, i) => ({
        ...point,
        coordinates: shape[i]!,
        distanceM: i * 225600,
      }));
      route.distanceM = 1128000;
      route.durationS = 47000 + 1200 * routeIndex;
    });
  }
  return { ...trip, corridor: corridorFixture(long) };
}
