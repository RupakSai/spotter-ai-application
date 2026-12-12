import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { destination, fixtureAnalysis, origin } from "./test/fixtures";

vi.mock("./RouteMap", () => ({
  RouteMap: ({
    children,
    timeZone,
  }: {
    children: React.ReactNode;
    timeZone?: string;
  }) => (
    <section aria-label="Interactive route map" data-time-zone={timeZone}>
      {children}
    </section>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mockRequests(
  analyze: (options?: RequestInit) => Promise<Response> = async () =>
    Response.json(fixtureAnalysis()),
) {
  return vi.fn(async (url: string, options?: RequestInit) => {
    if (url.includes("/health/")) return Response.json({ status: "ok" });
    if (url.includes("/location/")) return Response.json(origin);
    if (url.includes("/suggestions/"))
      return Response.json({
        suggestions: [
          url.toLowerCase().includes("pitt") ? destination : origin,
        ],
      });
    return analyze(options);
  });
}

async function fillLocations() {
  const from = screen.getByRole("combobox", { name: "Origin" });
  fireEvent.focus(from);
  fireEvent.change(from, { target: { value: "Balti" } });
  fireEvent.click(await screen.findByRole("option", { name: origin.label }));
  await screen.findByText(/Local time in New York/);
  const to = screen.getByRole("combobox", { name: "Destination" });
  fireEvent.focus(to);
  fireEvent.change(to, { target: { value: "Pitt" } });
  fireEvent.click(
    await screen.findByRole("option", { name: destination.label }),
  );
}

const compare = () =>
  fireEvent.click(screen.getByRole("button", { name: "Compare routes" }));

it("validates missing inputs and only reports the service when it is down", async () => {
  const fetch = mockRequests();
  vi.stubGlobal("fetch", fetch);
  render(<App />);
  await waitFor(() =>
    expect(fetch.mock.calls.some(([url]) => url.includes("/health/"))).toBe(
      true,
    ),
  );
  compare();
  await screen.findByText("Enter an origin address or city.");
  expect(screen.getByText("Enter a destination address or city.")).toBeTruthy();
  expect(screen.queryByText(/Service unavailable/)).toBeNull();
});

it("submits resolved locations and interval, then explains the recommendation and inspects a checkpoint with missing weather", async () => {
  const fetch = mockRequests();
  vi.stubGlobal("fetch", fetch);
  render(<App />);
  await fillLocations();
  fireEvent.click(screen.getByRole("radio", { name: "10 mi" }));
  compare();
  await screen.findByText("Route 1 has 52.8 fewer Severe miles than Route 2.");
  const hero = screen.getByRole("status", { name: "Recommendation" });
  expect(within(hero).getByRole("heading", { name: "Route 1" })).toBeTruthy();
  expect(
    within(hero).getByText("Lower weather risk and the fastest option."),
  ).toBeTruthy();
  const options = fetch.mock.calls.find(([url]) =>
    url.includes("/analyze/"),
  )?.[1];
  const body = options?.body as URLSearchParams;
  expect(body.get("originId")).toBe(origin.id);
  expect(body.get("destinationId")).toBe(destination.id);
  expect(body.get("spacingMiles")).toBe("10");
  expect(screen.getByText(/weather every 10 mi/)).toBeTruthy();

  const route3 = screen.getByRole("button", { name: /^Route 3/ });
  expect(route3.textContent).toContain("+37 min");
  expect(route3.textContent).toContain("Not recommended");
  fireEvent.click(route3);
  expect(route3.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("Truck restriction on this route")).toBeTruthy();
  fireEvent.click(screen.getByText("All checkpoints"));
  fireEvent.click(screen.getByRole("button", { name: /^Checkpoint 2(?!\d)/ }));
  const card = screen.getByRole("region", { name: "Checkpoint details" });
  expect(within(card).getByRole("heading", { name: "Checkpoint 2" })).toBe(
    document.activeElement,
  );
  expect(within(card).getAllByText("Unavailable")).toHaveLength(2);
  expect(within(card).getByText("Approximate arrival")).toBeTruthy();
  fireEvent.click(
    within(card).getByRole("button", { name: "Next checkpoint" }),
  );
  expect(
    within(card).getByRole("heading", { name: "Checkpoint 3" }),
  ).toBeTruthy();
  fireEvent.keyDown(card, { key: "Escape" });
  expect(
    screen.queryByRole("region", { name: "Checkpoint details" }),
  ).toBeNull();
});

it("opens the checkpoint behind a weather stretch", async () => {
  vi.stubGlobal("fetch", mockRequests());
  render(<App />);
  await fillLocations();
  compare();
  await screen.findByText("Weather to watch");
  fireEvent.click(screen.getByRole("button", { name: /^High ?Miles 148–198/ }));
  const card = screen.getByRole("region", { name: "Checkpoint details" });
  expect(
    within(card).getByRole("heading", { name: "Checkpoint 3" }),
  ).toBeTruthy();
  expect(within(card).getByText(/Mile 148/)).toBeTruthy();
  fireEvent.click(
    within(card).getByRole("button", { name: "Close checkpoint details" }),
  );
  expect(
    screen.queryByRole("region", { name: "Checkpoint details" }),
  ).toBeNull();
});

it("preserves backend suggestions on ambiguity and retries an error", async () => {
  const simulate = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        {
          error: {
            message: "More than one location matches the address.",
            code: "ambiguous_location",
            fields: { destination: "Choose a destination." },
            suggestions: [destination],
          },
        },
        { status: 422 },
      ),
    )
    .mockResolvedValueOnce(Response.json(fixtureAnalysis(2, false)));
  vi.stubGlobal("fetch", mockRequests(simulate));
  render(<App />);
  await fillLocations();
  compare();
  await screen.findByRole("alert");
  expect(screen.getByText("Choose a destination.")).toBeTruthy();
  fireEvent.click(
    await screen.findByRole("option", { name: destination.label }),
  );
  compare();
  await screen.findByText("No eligible recommendation");
  expect(screen.getByText("No route qualifies right now")).toBeTruthy();
  expect(
    screen.getByText("Only 2 of 3 route options are available."),
  ).toBeTruthy();
  expect(screen.queryByText("Recommended", { exact: true })).toBeNull();
  expect(simulate).toHaveBeenCalledTimes(2);
});

it("cancels outdated trip requests on edits and does not submit duplicates", async () => {
  const futures: {
    signal: AbortSignal;
    finish: (response: Response) => void;
  }[] = [];
  const fetch = mockRequests(
    (options) =>
      new Promise((finish) => {
        futures.push({ signal: options?.signal as AbortSignal, finish });
      }),
  );
  vi.stubGlobal("fetch", fetch);
  render(<App />);
  await fillLocations();
  const submit = screen.getByRole("button", { name: "Compare routes" });
  fireEvent.click(submit);
  await screen.findByRole("button", { name: "Comparing routes…" });
  expect((submit as HTMLButtonElement).disabled).toBe(true);
  expect(
    screen.getByText(/Finding up to three truck routes/, { selector: "p" }),
  ).toBeTruthy();
  fireEvent.click(submit);
  expect(futures).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Cargo weight"), {
    target: { value: "42000" },
  });
  expect(futures[0]?.signal.aborted).toBe(true);
  futures[0]?.finish(Response.json(fixtureAnalysis()));
  await waitFor(() =>
    expect(screen.queryByText("Recommended route")).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Compare routes" }));
  await screen.findByRole("button", { name: "Cancel" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(futures[1]?.signal.aborted).toBe(true);
  expect(screen.getByRole("button", { name: "Compare routes" })).toBeTruthy();
});

it("resolves a typed origin before proposing a reviewable departure", async () => {
  const fetch = mockRequests();
  vi.stubGlobal("fetch", fetch);
  render(<App />);
  fireEvent.change(screen.getByRole("combobox", { name: "Origin" }), {
    target: { value: "Baltimore" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Destination" }), {
    target: { value: "Pittsburgh" },
  });
  compare();
  await screen.findByText(/Check the departure time in its local time zone/);
  expect(
    fetch.mock.calls.some(([url]) => url.includes("/location/?q=Baltimore")),
  ).toBe(true);
  expect(fetch.mock.calls.some(([url]) => url.includes("/analyze/"))).toBe(
    false,
  );
  fireEvent.change(screen.getByLabelText("Time"), { target: { value: "" } });
  compare();
  await screen.findByText("Enter a departure date and time.");
});

it("swaps origin and destination and re-resolves the new origin", async () => {
  const fetch = mockRequests();
  vi.stubGlobal("fetch", fetch);
  render(<App />);
  await fillLocations();
  fireEvent.click(
    screen.getByRole("button", { name: "Swap origin and destination" }),
  );
  expect(
    (screen.getByRole("combobox", { name: "Origin" }) as HTMLInputElement)
      .value,
  ).toBe(destination.label);
  expect(
    (screen.getByRole("combobox", { name: "Destination" }) as HTMLInputElement)
      .value,
  ).toBe(origin.label);
  await waitFor(() =>
    expect(
      fetch.mock.calls.filter(([url]) => url.includes("/location/")),
    ).toHaveLength(2),
  );
});

it("keeps service and analysis failures visible, retries, and flags stale results after edits", async () => {
  let trips = 0;
  const mock = mockRequests(async () => {
    trips++;
    if (trips === 1) throw new Error("network failure");
    return Response.json(fixtureAnalysis());
  });
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) =>
    url.includes("/health/")
      ? Promise.resolve(Response.json({ status: "offline" }))
      : mock(url, options),
  );
  render(<App />);
  await screen.findByText(/Service unavailable/);
  await fillLocations();
  compare();
  await screen.findByText(
    "Routecast couldn’t be reached. Check your connection and try again.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Recommended route", { exact: true });
  fireEvent.click(screen.getByRole("button", { name: "Edit trip" }));
  fireEvent.change(screen.getByLabelText("Cargo weight"), {
    target: { value: "41000" },
  });
  expect(screen.getByRole("button", { name: "Update routes" })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Back to previous results" }),
  );
  await screen.findByText("Trip details changed");
  expect(screen.getByText(/35,000 lb/)).toBeTruthy();
});

it("handles a failed origin lookup without interpreting the time in the browser zone", async () => {
  const mock = mockRequests();
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) =>
    url.includes("/location/")
      ? Promise.resolve(
          Response.json(
            { error: { message: "Location provider offline." } },
            { status: 503 },
          ),
        )
      : mock(url, options),
  );
  render(<App />);
  const from = screen.getByRole("combobox", { name: "Origin" });
  fireEvent.focus(from);
  fireEvent.change(from, { target: { value: "Baltim" } });
  fireEvent.click(await screen.findByRole("option", { name: origin.label }));
  await screen.findByText("Location provider offline.");
  expect(
    screen.getByText("Departure uses the origin’s time zone"),
  ).toBeTruthy();
});

it("keeps the displayed trip's time zone after the origin is edited", async () => {
  vi.stubGlobal("fetch", mockRequests());
  render(<App />);
  await fillLocations();
  compare();
  await screen.findByText("Recommended route", { exact: true });
  fireEvent.click(screen.getByRole("button", { name: "Edit trip" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Origin" }), {
    target: { value: "Denver" },
  });
  expect(
    screen.getByRole("region", { name: "Interactive route map" }).dataset
      .timeZone,
  ).toBe("America/New_York");
});

it("marks expired advice unavailable on arrival and allows a new analysis", async () => {
  const expired = {
    ...fixtureAnalysis(),
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  };
  const analyze = vi
    .fn()
    .mockResolvedValueOnce(Response.json(expired))
    .mockResolvedValueOnce(Response.json(fixtureAnalysis()));
  vi.stubGlobal("fetch", mockRequests(analyze));
  render(<App />);
  await fillLocations();
  compare();
  await screen.findByText("Trip forecast expired");
  expect(screen.queryByText("Recommended route", { exact: true })).toBeNull();
  expect(screen.queryByText("Recommended", { exact: true })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByText("Recommended route", { exact: true });
});

it("withdraws a recommendation when the displayed forecast expires", async () => {
  vi.stubGlobal(
    "fetch",
    mockRequests(async () =>
      Response.json({
        ...fixtureAnalysis(),
        expiresAt: new Date(Date.now() + 600).toISOString(),
      }),
    ),
  );
  render(<App />);
  await fillLocations();
  compare();
  await screen.findByText("Recommended route", { exact: true });
  await screen.findByText("Trip forecast expired", {}, { timeout: 2500 });
});

it("keeps the planner available when the service health request fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("network failure")),
  );
  render(<App />);
  await screen.findByText(/Service unavailable/);
  expect(screen.getByRole("combobox", { name: "Origin" })).toBeTruthy();
});
