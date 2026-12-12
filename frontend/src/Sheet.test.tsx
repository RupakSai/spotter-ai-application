import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { Sheet } from "./Sheet";
import type { Snap } from "./Sheet";

afterEach(cleanup);

function Harness({ initial }: { initial: Snap }) {
  const [snap, setSnap] = useState<Snap>(initial);
  return (
    <Sheet snap={snap} onSnap={setSnap} label="Trip results">
      <p>Content</p>
    </Sheet>
  );
}

it("toggles between half and full height and publishes its height for the map", () => {
  render(<Harness initial="half" />);
  const sheet = screen.getByRole("region", { name: "Trip results" });
  const grip = screen.getByRole("button", { name: "Expand panel" });
  expect(sheet.dataset.mapEdge).toBe("bottom");
  expect(grip.getAttribute("aria-expanded")).toBe("false");
  const half = sheet.style.height;
  expect(document.documentElement.style.getPropertyValue("--sheet-h")).toBe(
    half,
  );
  fireEvent.click(grip);
  expect(sheet.dataset.snap).toBe("full");
  fireEvent.click(screen.getByRole("button", { name: "Collapse panel" }));
  expect(sheet.dataset.snap).toBe("half");
});

it("snaps to the nearest height after a drag without treating it as a tap", () => {
  render(<Harness initial="half" />);
  const sheet = screen.getByRole("region", { name: "Trip results" });
  const grip = sheet.querySelector(".sheet-grip")!;
  grip.setPointerCapture = () => undefined;
  fireEvent.pointerDown(grip, { clientY: 400, pointerId: 1 });
  fireEvent.pointerMove(grip, { clientY: 700, pointerId: 1 });
  fireEvent.pointerUp(grip, { clientY: 700, pointerId: 1 });
  fireEvent.click(screen.getByRole("button", { name: "Expand panel" }));
  expect(sheet.dataset.snap).toBe("peek");
});
