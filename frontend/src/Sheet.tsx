import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";

export type Snap = "peek" | "half" | "full";

function snapHeights(viewport: number) {
  return {
    peek: Math.min(176, Math.round(viewport * 0.26)),
    half: Math.round(viewport * 0.5),
    full: Math.max(240, viewport - 72),
  } satisfies Record<Snap, number>;
}

/** Bottom sheet for narrow screens: drag the handle or tap it to resize. */
export function Sheet({
  snap,
  label,
  onSnap,
  children,
}: {
  snap: Snap;
  label: string;
  onSnap: (snap: Snap) => void;
  children: ReactNode;
}) {
  const [viewport, setViewport] = useState(() => window.innerHeight);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const drag = useRef<{ y: number; height: number; moved: boolean } | null>(
    null,
  );
  const dragged = useRef(false);
  const body = useRef<HTMLDivElement>(null);
  const heights = snapHeights(viewport);
  const height = dragHeight ?? heights[snap];

  useEffect(() => {
    const resize = () => setViewport(window.innerHeight);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--sheet-h", `${height}px`);
    return () => {
      document.documentElement.style.removeProperty("--sheet-h");
    };
  }, [height]);

  useEffect(() => {
    if (snap === "peek" && body.current) body.current.scrollTop = 0;
  }, [snap]);

  function start(event: PointerEvent<HTMLDivElement>) {
    drag.current = { y: event.clientY, height, moved: false };
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current) return;
    const delta = current.y - event.clientY;
    if (!current.moved && Math.abs(delta) > 6) {
      current.moved = true;
      // Capture only once a drag starts, so a plain tap still clicks.
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (current.moved)
      setDragHeight(
        Math.max(
          heights.peek - 40,
          Math.min(heights.full, current.height + delta),
        ),
      );
  }

  function end() {
    const current = drag.current;
    drag.current = null;
    dragged.current = Boolean(current?.moved);
    if (!current?.moved || dragHeight === null) {
      setDragHeight(null);
      return;
    }
    const nearest = (Object.keys(heights) as Snap[]).reduce((best, next) =>
      Math.abs(heights[next] - dragHeight) <
      Math.abs(heights[best] - dragHeight)
        ? next
        : best,
    );
    setDragHeight(null);
    onSnap(nearest);
  }

  const next: Snap =
    snap === "full" ? "half" : snap === "half" ? "full" : "half";

  return (
    <section
      className={`sheet${dragHeight !== null ? " is-dragging" : ""}`}
      style={{ height }}
      data-map-edge="bottom"
      data-snap={snap}
      aria-label={label}
    >
      <div
        className="sheet-grip"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <button
          type="button"
          className="grip"
          aria-label={snap === "full" ? "Collapse panel" : "Expand panel"}
          aria-expanded={snap === "full"}
          onClick={() => {
            if (dragged.current) {
              dragged.current = false;
              return;
            }
            onSnap(next);
          }}
        >
          <span aria-hidden="true" />
        </button>
      </div>
      <div className="sheet-body" ref={body}>
        {children}
      </div>
    </section>
  );
}
