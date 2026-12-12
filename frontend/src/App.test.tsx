import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./App";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("reports a healthy backend", async () => {
  const fetchHealth = vi
    .fn()
    .mockResolvedValue(Response.json({ status: "ok" }));
  vi.stubGlobal("fetch", fetchHealth);

  render(<App />);

  await screen.findByText("Routing API connected.");
  expect(fetchHealth.mock.calls[0]?.[0]).toBe("/api/health/");
});

test("reports an invalid health response as unavailable", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json({ status: "unknown" })),
  );

  render(<App />);

  await screen.findByText("Routing API unavailable.");
});
