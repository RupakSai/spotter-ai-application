import { afterEach, expect, it, vi } from "vitest";
import {
  ApiError,
  analyzeTrip,
  checkHealth,
  createSuggestionSearch,
  resolveOrigin,
  suggest,
} from "./api";
import { fixtureAnalysis } from "./test/fixtures";

afterEach(() => {
  document.cookie = "csrftoken=; Max-Age=0";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shares in-flight searches and caches valid results for one planner", async () => {
  const fetch = vi.fn<typeof window.fetch>().mockResolvedValue(
    Response.json({
      suggestions: [{ id: "here:example", label: "Example City" }],
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const search = createSuggestionSearch();
  const first = new AbortController();
  const second = new AbortController();
  const a = search("Example City", first.signal);
  const b = search(" example city ", second.signal);
  first.abort();
  await Promise.all([a, b]);
  expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
  await expect(search("EXAMPLE CITY", second.signal)).resolves.toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each(["5", "date"])(
  "honors Retry-After across queries (%s) and recovers on explicit retry",
  async (format) => {
    const now = Date.UTC(2026, 11, 13);
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const header =
      format === "date" ? new Date(now + 5000).toUTCString() : format;
    const fetch = vi
      .fn<typeof window.fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "provider_budget_exhausted" } },
          { status: 503, headers: { "Retry-After": header } },
        ),
      )
      .mockResolvedValueOnce(Response.json({ suggestions: [] }));
    vi.stubGlobal("fetch", fetch);
    const search = createSuggestionSearch();
    const signal = new AbortController().signal;
    await expect(search("Chicago", signal)).rejects.toMatchObject({
      retryAt: now + 5000,
    });
    await expect(search("Dallas", signal)).rejects.toMatchObject({
      code: "provider_budget_exhausted",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(now + 5000);
    await expect(search("Dallas", signal)).resolves.toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

it("rejects malformed suggestions and location coordinates before they reach the planner", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ suggestions: {} }))
    .mockResolvedValueOnce(Response.json({ suggestions: [null] }))
    .mockResolvedValueOnce(
      Response.json({ id: "a", label: "Place", coordinates: ["32", 40] }),
    )
    .mockResolvedValueOnce(
      Response.json({ id: "a", label: "Place", coordinates: [32, 140] }),
    )
    .mockResolvedValueOnce(Response.json({ id: "a", label: "Place" }));
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  await expect(suggest("Place", signal)).rejects.toThrow("unexpected response");
  await expect(suggest("Place", signal)).rejects.toThrow("unexpected response");
  for (let i = 0; i < 3; i++)
    await expect(resolveOrigin("Place", undefined, signal)).rejects.toThrow(
      "unexpected response",
    );
});

it("attaches the same-origin CSRF token only to the trip submission", async () => {
  const fetch = vi
    .fn<typeof window.fetch>()
    .mockResolvedValue(Response.json(fixtureAnalysis()));
  vi.stubGlobal("fetch", fetch);
  document.cookie = "csrftoken=FixtureToken123; Path=/";
  const fields = new URLSearchParams({ includeCorridor: "1" });
  await expect(
    analyzeTrip(fields, new AbortController().signal),
  ).resolves.toMatchObject({
    recommendation: { routeId: "route-1" },
  });
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({
    credentials: "same-origin",
    method: "POST",
    headers: { "X-CSRFToken": "FixtureToken123" },
    body: fields,
  });
});

it("handles malformed upstream errors and successful response envelopes", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response("<html>upstream error</html>", { status: 502 }),
    )
    .mockResolvedValueOnce(new Response("{"))
    .mockResolvedValueOnce(Response.json({ routes: [] }));
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  await expect(suggest("A City", signal)).rejects.toBeInstanceOf(ApiError);
  await expect(checkHealth(signal)).rejects.toThrow("unexpected response");
  await expect(analyzeTrip(new URLSearchParams(), signal)).rejects.toThrow(
    "came back incomplete",
  );
});
