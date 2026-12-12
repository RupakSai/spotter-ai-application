import { afterEach, expect, it, vi } from "vitest";
import {
  ApiError,
  analyzeTrip,
  checkHealth,
  resolveOrigin,
  suggest,
} from "./api";
import { fixtureAnalysis } from "./test/fixtures";

afterEach(() => {
  document.cookie = "csrftoken=; Max-Age=0";
  vi.unstubAllGlobals();
});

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
