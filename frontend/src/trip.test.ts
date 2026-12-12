import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import {
  clockTime,
  dayAndTime,
  departureDefault,
  departureInstant,
  duration,
  localTime,
  measurement,
  miles,
  roundedMiles,
  timeZoneAt,
  validateTrip,
  zoneAbbreviation,
  zoneLabel,
} from "./trip";

const now = Temporal.Instant.from("2026-06-20T10:00:00Z");

describe("origin-based departures", () => {
  it("detects origin and checkpoint timezones from coordinates", () => {
    expect(timeZoneAt([-76.6122, 39.2904])).toBe("America/New_York");
    expect(timeZoneAt([-118.2437, 34.0522])).toBe("America/Los_Angeles");
    expect(timeZoneAt([NaN, 0])).toBe("UTC");
  });
  it("converts the origin wall clock independently of the browser zone", () => {
    expect(
      departureInstant("2026-06-20", "08:00", "America/New_York", now),
    ).toBe("2026-06-20T12:00:00Z");
    expect(
      departureInstant("2026-06-20", "08:00", "America/Los_Angeles", now),
    ).toBe("2026-06-20T15:00:00Z");
    expect(departureDefault("America/Los_Angeles", now)).toEqual({
      date: "2026-06-20",
      time: "03:30",
    });
  });
  it("rejects elapsed, unsupported, missing, and DST-ambiguous times", () => {
    expect(() =>
      departureInstant("", "12:00", "America/New_York", now),
    ).toThrow("Enter a departure");
    expect(() =>
      departureInstant("2026-06-20", "03:00", "America/New_York", now),
    ).toThrow("has not passed");
    expect(() =>
      departureInstant("2026-07-20", "12:00", "America/New_York", now),
    ).toThrow("seven days");
    expect(() =>
      departureInstant("2026-03-08", "02:30", "America/New_York", now),
    ).toThrow("unambiguous");
    expect(() =>
      departureInstant("2026-11-01", "01:30", "America/New_York", now),
    ).toThrow("unambiguous");
  });
});

it("validates supported trip input and preserves missing measurement semantics", () => {
  expect(validateTrip("", "", "NaN")).toHaveProperty("loadLb");
  expect(validateTrip("", "", "0")).toHaveProperty("destination");
  expect(validateTrip("Baltimore", "Pittsburgh", "40000.001")).toEqual({});
  expect(measurement(null)).toBe("Unavailable");
  expect(measurement(0)).toBe("0");
  expect(duration(3930)).toBe("1 h 6 min");
  expect(duration(1800)).toBe("30 min");
  expect(roundedMiles(800)).toBe("<1");
  expect(roundedMiles(160934.4)).toBe("100");
  expect(
    zoneAbbreviation("America/New_York", new Date("2026-06-20T12:00:00Z")),
  ).toBe("EDT");
  expect(clockTime("2026-06-20T12:00:00Z", "America/Chicago", true)).toBe(
    "7:00 AM CDT",
  );
  expect(dayAndTime("2026-12-12T14:00:00Z", "America/New_York")).toBe(
    "Sat, Dec 12, 9:00 AM EST",
  );
  expect(miles(1609.344)).toBe(1);
  expect(localTime("2026-06-20T12:00:00Z", "America/New_York")).toMatch(
    /8:00 AM EDT/,
  );
  expect(zoneLabel("America/New_York")).toBe("New York");
});
