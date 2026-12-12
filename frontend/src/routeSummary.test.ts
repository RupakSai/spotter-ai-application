import { expect, it } from "vitest";
import type { Analysis } from "./api";
import {
  checkpointName,
  conditionsText,
  extraMinutes,
  minutesText,
  recommendationHeadline,
  routeOutlook,
  weatherStretches,
} from "./routeSummary";
import { fixtureAnalysis } from "./test/fixtures";

function recommend(
  analysis: Analysis,
  routeId: string | null,
  reason: string,
): Analysis {
  return {
    ...analysis,
    recommendation: { routeId, reason, explanation: "Backend reason." },
  };
}

it("phrases the backend recommendation without re-ranking routes", () => {
  const trip = fixtureAnalysis();
  expect(recommendationHeadline(trip, false)).toMatchObject({
    tone: "recommended",
    eyebrow: "Recommended route",
    title: "Route 1",
    summary: "Lower weather risk and the fastest option.",
    routeIndex: 0,
  });
  // A slower route chosen by the backend keeps its index and states the cost.
  expect(
    recommendationHeadline(
      recommend(trip, "route-2", "fewest_high_miles"),
      false,
    ),
  ).toMatchObject({
    title: "Route 2",
    summary:
      "Lower weather risk, with 18 min more driving than the fastest option.",
  });
  expect(
    recommendationHeadline(
      recommend(trip, "route-1", "only_eligible_route"),
      false,
    ).summary,
  ).toBe("The only route that qualifies and the fastest option.");
  expect(
    recommendationHeadline(
      recommend(trip, "route-1", "shortest_travel_time"),
      false,
    ).summary,
  ).toBe("Same weather risk as the other options, and the quickest drive.");
  expect(
    recommendationHeadline({ ...trip, routes: trip.routes.slice(0, 1) }, false)
      .summary,
  ).toBe("The only route found for this trip.");
});

it("never recommends when the backend has no eligible route or advice expired", () => {
  const trip = fixtureAnalysis(2, false);
  expect(recommendationHeadline(trip, false)).toMatchObject({
    tone: "blocked",
    eyebrow: "No eligible recommendation",
    routeIndex: null,
  });
  expect(recommendationHeadline(fixtureAnalysis(), true)).toMatchObject({
    tone: "expired",
    eyebrow: "Trip forecast expired",
    routeIndex: null,
  });
});

it("summarizes each route by its most serious weather or its exclusion", () => {
  const [first, second, third] = fixtureAnalysis().routes;
  expect(routeOutlook(first!)).toEqual({
    tone: "danger",
    text: "49 mi of high-risk weather",
  });
  expect(routeOutlook(second!)).toEqual({
    tone: "danger",
    text: "53 mi of severe weather",
  });
  expect(routeOutlook(third!)).toEqual({
    tone: "blocked",
    text: "Not recommended · Forecast missing on part of the route · Truck restriction",
  });
  const calm = structuredClone(first!);
  calm.riskSummary.milesByRisk = {
    low: 247,
    moderate: 0,
    high: 0,
    severe: 0,
    no_travel: 0,
    unknown: 0,
  };
  expect(routeOutlook(calm).tone).toBe("clear");
  calm.riskSummary.milesByRisk.moderate = 0.4;
  expect(routeOutlook(calm).text).toBe("under 1 mi of moderate weather");
});

it("groups consecutive risky segments into stretches and focuses the matching checkpoint", () => {
  const routes = fixtureAnalysis().routes;
  expect(weatherStretches(routes[0]!)).toEqual([
    { risk: "moderate", from: 1, to: 3, focus: 1 },
    { risk: "high", from: 3, to: 4, focus: 3 },
  ]);
  expect(weatherStretches(routes[2]!).map((stretch) => stretch.risk)).toEqual([
    "moderate",
    "high",
    "unknown",
    "severe",
    "no_travel",
  ]);
});

it("describes the conditions that drive a checkpoint's risk", () => {
  const point = structuredClone(fixtureAnalysis().routes[1]!.checkpoints[2]!);
  expect(conditionsText(point)).toBe("Wind 48 mph · Rain 0.36 in/h");
  point.riskFactors = [
    { condition: "wind_load_above_30000", risk: point.risk },
    { condition: "rain", risk: "high" },
  ];
  expect(conditionsText(point)).toBe("Wind 48 mph with a heavy load");
  point.risk = "unknown";
  expect(conditionsText(point)).toBe("Forecast unavailable");
});

it("formats durations, extra time and checkpoint names", () => {
  const routes = fixtureAnalysis().routes;
  expect(extraMinutes(routes[2]!, routes)).toBe(37);
  expect(extraMinutes(routes[0]!, routes)).toBe(0);
  expect(minutesText(45)).toBe("45 min");
  expect(minutesText(60)).toBe("1 h");
  expect(minutesText(95)).toBe("1 h 35 min");
  expect(checkpointName(0, 6)).toBe("Departure");
  expect(checkpointName(3, 6)).toBe("Checkpoint 3");
  expect(checkpointName(5, 6)).toBe("Arrival");
});
