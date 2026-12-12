import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ForecastTimeline } from "./ForecastTimeline";
import { corridorFixture } from "./test/fixtures";

afterEach(cleanup);

it("separates selected forecast time and visual layer from trip risk", () => {
  const onHour = vi.fn();
  const onLayer = vi.fn();
  const onToggle = vi.fn();
  const props = {
    corridor: corridorFixture(),
    hour: 0,
    layer: "wind" as const,
    visible: true,
    zone: "America/New_York",
    onHour,
    onLayer,
    onToggle,
  };
  const view = render(<ForecastTimeline {...props} />);
  expect(
    screen.getByText(
      "Map weather at the selected time. Route risk uses checkpoint arrivals.",
    ),
  ).toBeTruthy();
  expect(
    (
      screen.getByRole("button", {
        name: "Previous forecast hour",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Next forecast hour" }));
  expect(onHour).toHaveBeenCalledWith(1);
  fireEvent.change(screen.getByRole("slider"), { target: { value: "48" } });
  expect(onHour).toHaveBeenCalledWith(48);
  fireEvent.click(screen.getByRole("button", { name: "Snow" }));
  expect(onLayer).toHaveBeenCalledWith("snow");
  fireEvent.click(screen.getByRole("button", { name: "Weather overlay" }));
  expect(onToggle).toHaveBeenCalledOnce();
  view.rerender(<ForecastTimeline {...props} hour={48} visible={false} />);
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
  expect(screen.getByText("Overlay hidden")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Previous forecast hour" }),
  );
  expect(onHour).toHaveBeenCalledWith(47);
});

it("labels an expired forecast and distinguishes missing data from valid zero precipitation", () => {
  const corridor = corridorFixture();
  corridor.frames[0]!.snow = Array(corridor.siteCount).fill(null);
  corridor.frames[1]!.snow = Array(corridor.siteCount).fill(0);
  const props = {
    corridor,
    layer: "snow" as const,
    visible: true,
    expired: true,
    zone: "America/Chicago",
    onHour: vi.fn(),
    onLayer: vi.fn(),
    onToggle: vi.fn(),
  };
  const view = render(<ForecastTimeline {...props} hour={0} />);
  expect(screen.getByText(/Forecast expired/)).toBeTruthy();
  expect(screen.getByText("No forecast coverage")).toBeTruthy();
  view.rerender(<ForecastTimeline {...props} hour={1} />);
  expect(screen.queryByText("No forecast coverage")).toBeNull();
  expect(screen.queryByText("Partial coverage")).toBeNull();
});
