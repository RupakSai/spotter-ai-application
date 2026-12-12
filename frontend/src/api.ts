import type { LineString, MultiLineString } from "geojson";

export type Point = [number, number];
export type Risk =
  "low" | "moderate" | "high" | "severe" | "no_travel" | "unknown";
export type Spacing = "10" | "25" | "50";
export type WeatherLayer = "wind" | "rain" | "snow";

export interface ForecastCorridor {
  anchorAt: string;
  expiresAt: string | null;
  siteCount: number;
  grid: {
    bounds: [number, number, number, number];
    columns: number;
    rows: number;
    spacingKm: number;
    cells: [number, number, number, number, number, number][];
    mask: Point[][];
  };
  frames: Record<WeatherLayer, (number | null)[]>[];
}

export interface Suggestion {
  id: string;
  label: string;
}

export interface Location extends Suggestion {
  coordinates: Point;
}

export interface Checkpoint {
  distanceM: number;
  coordinates: Point;
  eta: string;
  etaQuality: "scheduled" | "span" | "section";
  etaWindow: { earliestAt: string; latestAt: string } | null;
  geometryRef: { line: number; vertex: number };
  weather: {
    available: boolean;
    status: string;
    windMph: number | null;
    rainInPerHour: number | null;
    snowInPerHour: number | null;
    retrievedAt: string | null;
  };
  risk: Risk;
  riskExplanation: string;
}

export interface TruckRoute {
  id: string;
  geometry: LineString | MultiLineString;
  distanceM: number;
  durationS: number;
  arrivalAt: string;
  checkpoints: Checkpoint[];
  riskSegments: { fromCheckpoint: number; toCheckpoint: number; risk: Risk }[];
  notices: { severity: string; code: string }[];
  eligibility: { eligible: boolean; reasons: string[] };
  riskSummary: {
    milesByRisk: Record<Risk, number>;
    averageRisk: number | null;
    weatherCoveragePercent: number;
  };
}

export interface Analysis {
  routes: TruckRoute[];
  generatedAt: string;
  expiresAt: string | null;
  requestedRouteCount: number;
  recommendation: {
    routeId: string | null;
    reason: string;
    explanation: string;
  };
  warnings: { code: string; message: string }[];
  corridor: ForecastCorridor | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code = "unavailable",
    readonly fields: Record<string, string> = {},
    readonly suggestions: Suggestion[] = [],
  ) {
    super(message);
  }
}

async function request<T>(
  url: string,
  signal: AbortSignal,
  options?: RequestInit,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "same-origin",
      ...options,
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ApiError("The trip service could not be reached. Try again.");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = body?.error;
    throw new ApiError(
      typeof error?.message === "string"
        ? error.message
        : "The trip service could not complete the request.",
      error?.code,
      error?.fields,
      error?.suggestions,
    );
  }
  if (!body || typeof body !== "object")
    throw new ApiError("The trip service returned an invalid response.");
  return body as T;
}

export async function suggest(value: string, signal: AbortSignal) {
  const response = await request<{ suggestions: Suggestion[] }>(
    "/api/geocoding/suggestions/?" + new URLSearchParams({ q: value }),
    signal,
  );
  return response.suggestions;
}

export function resolveOrigin(
  value: string,
  id: string | undefined,
  signal: AbortSignal,
) {
  return request<Location>(
    "/api/geocoding/location/?" +
      new URLSearchParams(id ? { id } : { q: value }),
    signal,
  );
}

export function checkHealth(signal: AbortSignal) {
  return request<{ status: string }>("/api/health/", signal);
}

export async function analyzeTrip(
  fields: URLSearchParams,
  signal: AbortSignal,
) {
  const csrf = document.cookie.match(/(?:^|;\s*)csrftoken=([a-zA-Z0-9]+)/)?.[1];
  const result = await request<Analysis>("/api/routes/analyze/", signal, {
    method: "POST",
    headers: csrf ? { "X-CSRFToken": csrf } : {},
    body: fields,
  });
  if (
    !Array.isArray(result.routes) ||
    !result.routes.length ||
    !result.recommendation
  ) {
    throw new ApiError("The route comparison returned an invalid response.");
  }
  return result;
}
