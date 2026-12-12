import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
  await screen.findByText(/Origin time zone · New York/);
  const to = screen.getByRole("combobox", { name: "Destination" });
  fireEvent.focus(to);
  fireEvent.change(to, { target: { value: "Pitt" } });
  fireEvent.click(
    await screen.findByRole("option", { name: destination.label }),
  );
}

it("validates missing inputs and checks service status", async () => {
  vi.stubGlobal("fetch", mockRequests());
  render(<App />);
  await screen.findByText("Service online");
  fireEvent.click(screen.getByRole("button", { name: "Analyze routes" }));
  await screen.findByText("Enter an origin address or city.");
  expect(screen.getByText("Enter a destination address or city.")).toBeTruthy();
});

it("submits resolved locations and interval, then opens a checkpoint with missing weather", async () => {
  const fetch = mockRequests();
  vi.stubGlobal("fetch", fetch);
  render(<App />);
  await fillLocations();
  fireEvent.click(screen.getByRole("radio", { name: "10 mi" }));
  fireEvent.click(screen.getByRole("button", { name: "Analyze routes" }));
  await screen.findByText("Route 1 has 52.8 fewer Severe miles than Route 2.");
  const options = fetch.mock.calls.find(([url]) =>
    url.includes("/analyze/"),
  )?.[1];
  expect((options?.body as URLSearchParams).get("originId")).toBe(origin.id);
  expect((options?.body as URLSearchParams).get("destinationId")).toBe(
    destination.id,
  );
  expect((options?.body as URLSearchParams).get("spacingMiles")).toBe("10");
  fireEvent.click(screen.getByRole("button", { name: /Route 3/ }));
  fireEvent.change(
    screen.getByRole("combobox", { name: "Inspect checkpoint" }),
    { target: { value: "2" } },
  );
  expect(screen.getByRole("heading", { name: "Checkpoint 3" })).toBeTruthy();
  expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(1);
  expect(
    screen.getByText("Critical truck restriction", { exact: false }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Close checkpoint details" }),
  );
  expect(screen.queryByRole("heading", { name: "Checkpoint 3" })).toBeNull();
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
  fireEvent.click(screen.getByRole("button", { name: "Analyze routes" }));
  await screen.findByRole("alert");
  fireEvent.click(
    await screen.findByRole("option", { name: destination.label }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Analyze routes" }));
  await screen.findByText("No eligible recommendation");
  expect(
    screen.getByText("Only 2 of 3 route options are available."),
  ).toBeTruthy();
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
  const submit = screen.getByRole("button", { name: "Analyze routes" });
  fireEvent.click(submit);
  await screen.findByRole("button", { name: "Analyzing routes…" });
  expect((submit as HTMLButtonElement).disabled).toBe(true);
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
  fireEvent.click(screen.getByRole("button", { name: "Analyze routes" }));
  await screen.findByText(/Review the departure time/);
  expect(
    fetch.mock.calls.some(([url]) => url.includes("/location/?q=Baltimore")),
  ).toBe(true);
  expect(fetch.mock.calls.some(([url]) => url.includes("/analyze/"))).toBe(
    false,
  );
  fireEvent.change(screen.getByLabelText("Time"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Analyze routes" }));
  await screen.findByText("Enter a departure date and time.");
});

it("keeps service and analysis failures visible and supports an explicit retry", async () => {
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
  await screen.findByText("Service unavailable");
  await fillLocations();
  fireEvent.click(screen.getByRole("button", { name: "Analyze routes" }));
  await screen.findByText("The trip service could not be reached. Try again.");
  fireEvent.click(screen.getByRole("button", { name: "Retry analysis" }));
  await screen.findByText("Recommended route", { exact: true });
  fireEvent.change(screen.getByLabelText("Cargo weight"), {
    target: { value: "41000" },
  });
  await screen.findByText(/Trip details changed/);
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
  fireEvent.click(screen.getByRole("button", { name: "Analyze routes" }));
  await screen.findByText("Recommended route", { exact: true });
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
  const button = screen.getByRole("button", { name: "Analyze routes" });
  fireEvent.click(button);
  await screen.findByText("Trip forecast expired");
  expect(screen.queryByText("Recommended route", { exact: true })).toBeNull();
  fireEvent.click(button);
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
  fireEvent.click(screen.getByRole("button", { name: "Analyze routes" }));
  await screen.findByText("Recommended route", { exact: true });
  await screen.findByText("Trip forecast expired", {}, { timeout: 2500 });
});

it("keeps the planner available when the service health request fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("network failure")),
  );
  render(<App />);
  await screen.findByText("Service unavailable");
  expect(screen.getByRole("combobox", { name: "Origin" })).toBeTruthy();
});
