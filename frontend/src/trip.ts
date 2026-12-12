import { Temporal } from "@js-temporal/polyfill";
import lookupZone from "@photostructure/tz-lookup";
import type { Point, Risk } from "./api";

export const risks = [
  "low",
  "moderate",
  "high",
  "severe",
  "no_travel",
  "unknown",
] as const;

export const riskStyles: Record<
  Risk,
  { label: string; color: string; meaning: string }
> = {
  low: {
    label: "Low",
    color: "#1b7a55",
    meaning: "Below every weather threshold",
  },
  moderate: {
    label: "Moderate",
    color: "#c99206",
    meaning: "Use extra care",
  },
  high: { label: "High", color: "#d0631b", meaning: "Hazardous conditions" },
  severe: { label: "Severe", color: "#c62f3b", meaning: "Avoid if possible" },
  no_travel: {
    label: "No Travel",
    color: "#6d1838",
    meaning: "Do not drive through",
  },
  unknown: {
    label: "Unknown",
    color: "#8b93a1",
    meaning: "No usable forecast",
  },
};

export const eligibilityLabels: Record<string, string> = {
  no_travel: "No Travel weather",
  critical_routing_notice: "Truck restriction",
  insufficient_weather_coverage: "Forecast missing on part of the route",
  unreliable_eta: "Arrival times too uncertain",
};

export function timeZoneAt([longitude, latitude]: Point) {
  if (![longitude, latitude].every(Number.isFinite)) return "UTC";
  return lookupZone(latitude, longitude);
}

export function departureDefault(zone: string, now = Temporal.Now.instant()) {
  const local = now.add({ minutes: 30 }).toZonedDateTimeISO(zone);
  return {
    date: local.toPlainDate().toString(),
    time: local.toPlainTime().toString({ smallestUnit: "minute" }),
  };
}

export function departureInstant(
  date: string,
  time: string,
  zone: string,
  now = Temporal.Now.instant(),
) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    throw new Error("Enter a departure date and time.");
  }
  let instant: Temporal.Instant;
  try {
    instant = Temporal.PlainDateTime.from(date + "T" + time)
      .toZonedDateTime(zone, { disambiguation: "reject" })
      .toInstant();
  } catch {
    throw new Error(
      "This time is invalid or occurs twice at the origin. Choose an unambiguous time.",
    );
  }
  if (Temporal.Instant.compare(instant, now.subtract({ minutes: 1 })) < 0) {
    throw new Error("Choose a departure that has not passed at the origin.");
  }
  if (Temporal.Instant.compare(instant, now.add({ hours: 168 })) > 0) {
    throw new Error("Choose a departure within the next seven days.");
  }
  return instant.toString({ smallestUnit: "second" });
}

export function validateTrip(
  origin: string,
  destination: string,
  weight: string,
) {
  const errors: Record<string, string> = {};
  if (origin.trim().length < 2 || origin.length > 128)
    errors.origin = "Enter an origin address or city.";
  if (destination.trim().length < 2 || destination.length > 128)
    errors.destination = "Enter a destination address or city.";
  if (!/^\d{1,6}(?:\.\d{1,3})?$/.test(weight))
    errors.loadLb = "Enter pounds from 0 to 999,999.999.";
  return errors;
}

export const miles = (metres: number) => metres / 1609.344;
export const number = (value: number, digits = 1) =>
  value.toLocaleString("en-US", { maximumFractionDigits: digits });
export const measurement = (value: number | null, digits = 1) =>
  value === null ? "Unavailable" : number(value, digits);

export function duration(seconds: number) {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

export function localTime(value: string, zone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(value));
}

export function clockTime(value: string, zone: string, withZone = false) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    ...(withZone ? { timeZoneName: "short" } : {}),
  }).format(new Date(value));
}

export function dayAndTime(value: string, zone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(value));
}

export function zoneLabel(zone: string) {
  return zone.split("/").at(-1)?.replaceAll("_", " ") ?? zone;
}

export function zoneAbbreviation(zone: string, at = new Date()) {
  return (
    new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value ?? zone
  );
}

export function roundedMiles(metres: number) {
  const value = miles(metres);
  return value > 0 && value < 1 ? "<1" : number(value, 0);
}
