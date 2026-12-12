import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ForecastTimeline } from "./ForecastTimeline";
import { corridorFixture } from "./test/fixtures";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function props(overrides = {}) {
  return {
    corridor: corridorFixture(),
    hour: 0,
    layer: "wind" as const,
    visible: true,
    zone: "America/New_York",
    onHour: vi.fn(),
    onLayer: vi.fn(),
    onToggle: vi.fn(),
    ...overrides,
  };
}

it("separates selected forecast time and visual layer from trip risk", () => {
  const base = props();
  const view = render(<ForecastTimeline {...base} />);
  expect(
    screen.getByText(
      /Route advice uses the forecast for when you reach each checkpoint/,
    ),
  ).toBeTruthy();
  expect(screen.getByText("Now")).toBeTruthy();
  expect(screen.getByText("Sat 9:00 AM")).toBeTruthy();
  expect(
    (
      screen.getByRole("button", {
        name: "Previous forecast hour",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Next forecast hour" }));
  expect(base.onHour).toHaveBeenCalledWith(1);
  fireEvent.change(screen.getByRole("slider"), { target: { value: "48" } });
  expect(base.onHour).toHaveBeenCalledWith(48);
  fireEvent.click(screen.getByRole("button", { name: "Snow" }));
  expect(base.onLayer).toHaveBeenCalledWith("snow");
  fireEvent.click(screen.getByRole("button", { name: "Weather overlay" }));
  expect(base.onToggle).toHaveBeenCalledOnce();
  view.rerender(<ForecastTimeline {...base} hour={48} visible={false} />);
  expect(
    (
      screen.getByRole("button", {
        name: "Next forecast hour",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toMatch(
    /\+48 hours.*Dec 14/,
  );
  expect(screen.getByText("+48 h")).toBeTruthy();
  expect(screen.getByText("Overlay hidden")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Previous forecast hour" }),
  );
  expect(base.onHour).toHaveBeenCalledWith(47);
});

it("labels risk thresholds, day changes and the trip's time on the road", () => {
  render(
    <ForecastTimeline
      {...props({
        tripWindow: {
          start: "2026-12-12T16:00:00Z",
          end: "2026-12-12T20:30:00Z",
        },
      })}
    />,
  );
  for (const tick of ["25", "35", "45", "55+"])
    expect(screen.getByText(tick)).toBeTruthy();
  expect(screen.getByTitle("Severe from 45 mph")).toBeTruthy();
  expect(screen.getByText("Sun")).toBeTruthy();
  expect(screen.getByText("Mon")).toBeTruthy();
  const band = document.querySelector<HTMLElement>(".trip-band");
  expect(parseFloat(band?.style.left ?? "")).toBeCloseTo((100 * 2) / 48, 3);
  expect(parseFloat(band?.style.width ?? "")).toBeCloseTo((100 * 4.5) / 48, 3);
  expect(screen.getByText("Your trip")).toBeTruthy();
});

it("plays through forecast hours without leaving the 0–48 hour range", () => {
  vi.useFakeTimers();
  const onHour = vi.fn();
  const view = render(<ForecastTimeline {...props({ hour: 47, onHour })} />);
  fireEvent.click(screen.getByRole("button", { name: "Play forecast" }));
  act(() => vi.advanceTimersByTime(700));
  expect(onHour).toHaveBeenLastCalledWith(48);
  view.rerender(<ForecastTimeline {...props({ hour: 48, onHour })} />);
  act(() => vi.advanceTimersByTime(700));
  expect(onHour).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Play forecast" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Play forecast" }));
  expect(onHour).toHaveBeenLastCalledWith(0);
});

it("labels an expired forecast and distinguishes missing data from valid zero precipitation", () => {
  const corridor = corridorFixture();
  corridor.frames[0]!.snow = Array(corridor.siteCount).fill(null);
  corridor.frames[1]!.snow = Array(corridor.siteCount).fill(0);
  const base = props({
    corridor,
    layer: "snow" as const,
    expired: true,
    zone: "America/Chicago",
  });
  const view = render(<ForecastTimeline {...base} hour={0} />);
  expect(screen.getByText(/Forecast expired/)).toBeTruthy();
  expect(screen.getByText("No forecast coverage")).toBeTruthy();
  view.rerender(<ForecastTimeline {...base} hour={1} />);
  expect(screen.queryByText("No forecast coverage")).toBeNull();
  expect(screen.queryByText("Partial coverage")).toBeNull();
});
