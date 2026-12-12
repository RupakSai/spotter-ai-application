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
        milesByRisk: {
          low: index === 0 ? 149 : 81,
          moderate: 33,
          high: 43,
          severe: index === 0 ? 0 : 50,
          no_travel: index === 2 ? 22 : 0,
          unknown: index === 2 ? 31 : 0,
        },
        averageRisk: index === 2 ? null : index === 0 ? 0.7 : 1.8,
        weatherCoveragePercent: index === 2 ? 88.4 : 100,
      },
    };
  });
  return {
    routes,
    generatedAt: new Date(anchor).toISOString(),
    expiresAt: new Date(anchor + 3600000).toISOString(),
    requestedRouteCount: 3,
    corridor: null,
    recommendation: eligible
      ? {
          routeId: "route-1",
          reason: "fewest_severe_miles",
          explanation: "Route 1 has 50 fewer Severe miles than Route 2.",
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
