import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Suggestion } from "./api";
import { createSuggestionSearch } from "./api";
import { LocationField } from "./LocationField";
import { destination, origin } from "./test/fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Field() {
  const [value, setValue] = useState("");
  const [selection, setSelection] = useState<Suggestion>();
  const [search] = useState(createSuggestionSearch);
  return (
    <LocationField
      label="Origin"
      placeholder="Address"
      value={value}
      selected={Boolean(selection)}
      icon={null}
      search={search}
      onChange={(text) => {
        setValue(text);
        setSelection(undefined);
      }}
      onSelect={(place) => {
        setValue(place.label);
        setSelection(place);
      }}
    />
  );
}

it("navigates options by keyboard and closes the list on Escape", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ suggestions: [origin, destination] })),
  );
  render(<Field />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "Place" } });
  await screen.findByRole("option", { name: origin.label });
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(
    screen
      .getByRole("option", { name: destination.label })
      .getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.getAttribute("aria-expanded")).toBe("false");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect((input as HTMLInputElement).value).toBe(origin.label);
});

it("ignores superseded suggestions after a slow response", async () => {
  const pending: {
    signal: AbortSignal;
    resolve: (response: Response) => void;
  }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url, options: RequestInit) =>
        new Promise<Response>((resolve) => {
          pending.push({ signal: options.signal as AbortSignal, resolve });
        }),
    ),
  );
  render(<Field />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "Balt" } });
  await waitFor(() => expect(pending).toHaveLength(1));
  fireEvent.change(input, { target: { value: "Pitt" } });
  expect(pending[0]?.signal.aborted).toBe(true);
  await waitFor(() => expect(pending).toHaveLength(2));
  pending[1]?.resolve(Response.json({ suggestions: [destination] }));
  await screen.findByRole("option", { name: destination.label });
  pending[0]?.resolve(Response.json({ suggestions: [origin] }));
  expect(screen.queryByRole("option", { name: origin.label })).toBeNull();
  fireEvent.blur(input);
  expect(input.getAttribute("aria-expanded")).toBe("false");
});

it("offers typed input for no matches and lets the user retry an outage", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ suggestions: [] }))
    .mockResolvedValueOnce(new Response("bad", { status: 503 }))
    .mockResolvedValueOnce(Response.json({ suggestions: [origin] }));
  vi.stubGlobal("fetch", fetch);
  render(<Field />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "unknown" } });
  await screen.findByText(/No suggestions/);
  fireEvent.change(input, { target: { value: "another" } });
  const notice = await screen.findByText(
    /Address suggestions are temporarily unavailable/,
  );
  expect(notice.textContent).not.toMatch(/full address/);
  fireEvent.click(
    screen.getByRole("button", { name: "Retry origin suggestions" }),
  );
  await screen.findByRole("option", { name: origin.label });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("reuses results across focus and equivalent edits", async () => {
  const fetch = vi.fn(async () => Response.json({ suggestions: [origin] }));
  vi.stubGlobal("fetch", fetch);
  render(<Field />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "Balt" } });
  await screen.findByRole("option", { name: origin.label });
  fireEvent.blur(input);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "BALT " } });
  await screen.findByRole("option", { name: origin.label });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("renders markup in provider labels as literal text", async () => {
  const label = "<em>Baltimore</em>, Maryland";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ suggestions: [{ ...origin, label }] })),
  );
  render(<Field />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "Balt" } });
  const option = await screen.findByRole("option", { name: label });
  expect(option.querySelector("em")).toBeNull();
  fireEvent.click(option);
  expect((input as HTMLInputElement).value).toBe(label);
});

it("clears the field from the trailing button and keeps focus in the input", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ suggestions: [origin] })),
  );
  render(<Field />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "Balt" } });
  const option = await screen.findByRole("option", { name: origin.label });
  expect(option.textContent).toBe("BaltimoreMD, USA");
  fireEvent.click(option);
  fireEvent.click(screen.getByRole("button", { name: "Clear origin" }));
  expect((input as HTMLInputElement).value).toBe("");
  expect(document.activeElement).toBe(input);
});
