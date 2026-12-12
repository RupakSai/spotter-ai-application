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
  riskFactors?: { condition: string; risk: Risk }[];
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
    readonly retryAt?: number,
  ) {
    super(message);
  }
}

function retryTime(header: string | null) {
  if (!header) return undefined;
  const time = /^\d+$/.test(header)
    ? Date.now() + Number(header) * 1000
    : Date.parse(header);
  return Number.isSafeInteger(time) && time > Date.now() ? time : undefined;
}

export function retryHint(retryAt: number) {
  const minutes = Math.ceil((retryAt - Date.now()) / 60_000);
  if (minutes <= 0) return "Try again now.";
  if (minutes === 1) return "Try again in about a minute.";
  if (minutes < 60) return `Try again in about ${minutes} minutes.`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1
    ? "Try again in about an hour."
    : `Try again in about ${hours} hours.`;
}

function validSuggestion(value: unknown): value is Suggestion {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<Suggestion>;
  return typeof item.id === "string" && typeof item.label === "string";
}

function invalidResponse() {
  return new ApiError(
    "Routecast received an unexpected response. Please try again.",
  );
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
    throw new ApiError(
      "Routecast couldn’t be reached. Check your connection and try again.",
    );
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = body?.error;
    throw new ApiError(
      typeof error?.message === "string"
        ? error.message
        : "Routecast couldn’t finish this request. Please try again.",
      error?.code,
      error?.fields,
      Array.isArray(error?.suggestions)
        ? error.suggestions.filter(validSuggestion)
        : [],
      retryTime(response.headers.get("Retry-After")),
    );
  }
  if (!body || typeof body !== "object") throw invalidResponse();
  return body as T;
}

export function createSuggestionSearch() {
  const cache = new Map<string, { items: Suggestion[]; expires: number }>();
  const pending = new Map<
    string,
    {
      controller: AbortController;
      result: Promise<Suggestion[]>;
      users: number;
    }
  >();
  let paused: ApiError | undefined;

  return async (query: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const key = query.trim().toLowerCase();
    const saved = cache.get(key);
    if (saved && saved.expires > Date.now()) return saved.items;
    if (paused?.retryAt && paused.retryAt > Date.now()) throw paused;
    let search = pending.get(key);
    if (!search) {
      const controller = new AbortController();
      const result = suggest(query.trim(), controller.signal)
        .then((items) => {
          if (!controller.signal.aborted) {
            cache.delete(key);
            cache.set(key, { items, expires: Date.now() + 60_000 });
            const oldest = cache.keys().next().value;
            if (oldest !== undefined && cache.size > 24) cache.delete(oldest);
          }
          return items;
        })
        .catch((error: unknown) => {
          if (
            !controller.signal.aborted &&
            error instanceof ApiError &&
            error.retryAt &&
            error.retryAt > (paused?.retryAt ?? 0)
          ) {
            paused = error;
          }
          throw error;
        })
        .finally(() => {
          if (pending.get(key)?.controller === controller) pending.delete(key);
        });
      search = { controller, result, users: 0 };
      pending.set(key, search);
    }

    const shared = search;
    shared.users++;
    function release() {
      shared.users--;
      if (shared.users === 0 && pending.get(key) === shared) {
        pending.delete(key);
        shared.controller.abort();
      }
    }
    signal.addEventListener("abort", release, { once: true });
    try {
      return await shared.result;
    } finally {
      signal.removeEventListener("abort", release);
      if (!signal.aborted) release();
    }
  };
}

export async function suggest(value: string, signal: AbortSignal) {
  const response = await request<{ suggestions: Suggestion[] }>(
    "/api/geocoding/suggestions/?" + new URLSearchParams({ q: value }),
    signal,
  );
  if (
    !Array.isArray(response.suggestions) ||
    !response.suggestions.every(validSuggestion)
  )
    throw invalidResponse();
  return response.suggestions;
}

export async function resolveOrigin(
  value: string,
  id: string | undefined,
  signal: AbortSignal,
) {
  const location = await request<Location>(
    "/api/geocoding/location/?" +
      new URLSearchParams(id ? { id } : { q: value }),
    signal,
  );
  if (
    !validSuggestion(location) ||
    !Array.isArray(location.coordinates) ||
    location.coordinates.length !== 2
  )
    throw invalidResponse();
  const [long, lat] = location.coordinates;
  if (
    !Number.isFinite(long) ||
    !Number.isFinite(lat) ||
    Math.abs(long) > 180 ||
    Math.abs(lat) > 90
  )
    throw invalidResponse();
  return location;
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
    !Array.isArray(result.warnings) ||
    typeof result.recommendation?.explanation !== "string" ||
    !result.routes.every(
      (route) =>
        Array.isArray(route?.geometry?.coordinates) &&
        Array.isArray(route.checkpoints) &&
        Array.isArray(route.riskSegments) &&
        Array.isArray(route.notices) &&
        Array.isArray(route.eligibility?.reasons) &&
        route.riskSummary?.milesByRisk,
    )
  ) {
    throw new ApiError(
      "The route comparison came back incomplete. Please try again.",
    );
  }
  return result;
}
