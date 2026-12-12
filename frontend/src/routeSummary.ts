import type { Analysis, Checkpoint, Risk, TruckRoute } from "./api";
import { eligibilityLabels, measurement, miles, riskStyles } from "./trip";

// Presentation helpers only. The backend recommendation stays the source of
// truth: nothing here ranks routes or changes a route's eligibility.

export const riskOrder: Record<Risk, number> = {
  unknown: -1,
  low: 0,
  moderate: 1,
  high: 2,
  severe: 3,
  no_travel: 4,
};

export const routeName = (index: number) => `Route ${index + 1}`;

export function fastestDuration(routes: TruckRoute[]) {
  return Math.min(...routes.map((route) => route.durationS));
}

/** Extra driving compared with the quickest option, in whole minutes. */
export function extraMinutes(route: TruckRoute, routes: TruckRoute[]) {
  return Math.max(
    0,
    Math.round((route.durationS - fastestDuration(routes)) / 60),
  );
}

export function minutesText(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${minutes} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export type HeadlineTone = "recommended" | "blocked" | "expired";

export interface Headline {
  tone: HeadlineTone;
  eyebrow: string;
  title: string;
  summary: string;
  routeIndex: number | null;
}

const reasonSummaries: Record<string, string> = {
  fewest_severe_miles: "Lower weather risk",
  fewest_high_miles: "Lower weather risk",
  lowest_average_risk: "Lower weather risk",
  shortest_travel_time: "Same weather risk as the other options",
  only_eligible_route: "The only route that qualifies",
  provider_order_tie: "Routes are evenly matched",
};

export function recommendationHeadline(
  analysis: Analysis,
  expired: boolean,
): Headline {
  if (expired) {
    return {
      tone: "expired",
      eyebrow: "Trip forecast expired",
      title: "Check again for current weather",
      summary:
        "This forecast is out of date, so no route is recommended. Run the check again before you leave.",
      routeIndex: null,
    };
  }
  const index = analysis.routes.findIndex(
    (route) => route.id === analysis.recommendation.routeId,
  );
  const route = analysis.routes[index];
  if (!route) {
    return {
      tone: "blocked",
      eyebrow: "No eligible recommendation",
      title: "No route qualifies right now",
      summary:
        "Every option has a problem listed below. Review them, or try a different departure time.",
      routeIndex: null,
    };
  }
  const extra = extraMinutes(route, analysis.routes);
  const reason =
    reasonSummaries[analysis.recommendation.reason] ?? "Recommended";
  const timing =
    extra > 0
      ? `, with ${minutesText(extra)} more driving than the fastest option`
      : analysis.recommendation.reason === "shortest_travel_time"
        ? ", and the quickest drive"
        : " and the fastest option";
  return {
    tone: "recommended",
    eyebrow: "Recommended route",
    title: routeName(index),
    summary:
      analysis.routes.length > 1
        ? `${reason}${timing}.`
        : "The only route found for this trip.",
    routeIndex: index,
  };
}

export type OutlookTone = "clear" | "watch" | "danger" | "blocked";

export function routeOutlook(route: TruckRoute): {
  tone: OutlookTone;
  text: string;
} {
  if (!route.eligibility.eligible) {
    const reasons = route.eligibility.reasons.map(
      (reason) => eligibilityLabels[reason] ?? reason.replaceAll("_", " "),
    );
    return {
      tone: "blocked",
      text: `Not recommended · ${reasons.join(" · ")}`,
    };
  }
  const byRisk = route.riskSummary.milesByRisk;
  const amount = (value: number) =>
    value > 0 && value < 1 ? "under 1 mi" : `${Math.round(value)} mi`;
  if (byRisk.severe > 0)
    return {
      tone: "danger",
      text: `${amount(byRisk.severe)} of severe weather`,
    };
  if (byRisk.high > 0)
    return {
      tone: "danger",
      text: `${amount(byRisk.high)} of high-risk weather`,
    };
  if (byRisk.moderate > 0)
    return {
      tone: "watch",
      text: `${amount(byRisk.moderate)} of moderate weather`,
    };
  return { tone: "clear", text: "Low weather risk the whole way" };
}

export interface Stretch {
  risk: Risk;
  from: number;
  to: number;
  focus: number;
}

/** Consecutive route segments that share a risk level above Low. */
export function weatherStretches(route: TruckRoute): Stretch[] {
  const stretches: Stretch[] = [];
  const segments = [...route.riskSegments].sort(
    (a, b) => a.fromCheckpoint - b.fromCheckpoint,
  );
  for (const segment of segments) {
    if (segment.risk === "low") continue;
    const last = stretches.at(-1);
    if (
      last &&
      last.risk === segment.risk &&
      last.to === segment.fromCheckpoint
    ) {
      last.to = segment.toCheckpoint;
    } else {
      stretches.push({
        risk: segment.risk,
        from: segment.fromCheckpoint,
        to: segment.toCheckpoint,
        focus: segment.fromCheckpoint,
      });
    }
  }
  for (const stretch of stretches) {
    const match = route.checkpoints
      .slice(stretch.from, stretch.to + 1)
      .findIndex((point) => point.risk === stretch.risk);
    stretch.focus = stretch.from + Math.max(0, match);
  }
  return stretches;
}

const factorText: Record<string, (point: Checkpoint) => string> = {
  wind: (point) => `Wind ${measurement(point.weather.windMph, 0)} mph`,
  wind_load_above_30000: (point) =>
    `Wind ${measurement(point.weather.windMph, 0)} mph with a heavy load`,
  wind_load_above_40000: (point) =>
    `Wind ${measurement(point.weather.windMph, 0)} mph with a heavy load`,
  rain: (point) => `Rain ${measurement(point.weather.rainInPerHour, 2)} in/h`,
  snow: (point) => `Snow ${measurement(point.weather.snowInPerHour, 2)} in/h`,
};

/** Short description of what drives a checkpoint's risk level. */
export function conditionsText(point: Checkpoint) {
  if (point.risk === "unknown") return "Forecast unavailable";
  const drivers = (point.riskFactors ?? [])
    .filter((factor) => factor.risk === point.risk)
    .map((factor) => factorText[factor.condition]?.(point))
    .filter((text): text is string => Boolean(text));
  if (drivers.length) return [...new Set(drivers)].join(" · ");
  const { windMph, rainInPerHour, snowInPerHour } = point.weather;
  const parts = [
    windMph !== null && `Wind ${measurement(windMph, 0)} mph`,
    rainInPerHour ? `Rain ${measurement(rainInPerHour, 2)} in/h` : false,
    snowInPerHour ? `Snow ${measurement(snowInPerHour, 2)} in/h` : false,
  ].filter((text): text is string => Boolean(text));
  return parts.join(" · ") || riskStyles[point.risk].meaning;
}

export function checkpointName(index: number, total: number) {
  if (index === 0) return "Departure";
  if (index === total - 1) return "Arrival";
  return `Checkpoint ${index}`;
}

export const mileMarker = (point: Checkpoint) =>
  `Mile ${Math.round(miles(point.distanceM))}`;
