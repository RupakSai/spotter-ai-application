import { AttributionControl, LngLatBounds, Map, Marker } from "maplibre-gl";
import type {
  ExpressionSpecification,
  GeoJSONSource,
  MapMouseEvent,
  StyleSpecification,
} from "maplibre-gl";
import { setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { Maximize2, Minus, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Analysis, ForecastCorridor, WeatherLayer } from "./api";
import { ForecastTimeline } from "./ForecastTimeline";
import { calloutAnchors, routeFeatures } from "./mapData";
import { routeName } from "./routeSummary";
import { duration } from "./trip";
import { useForecastOverlay } from "./useForecastOverlay";

declare const __MAPTILER_BROWSER_KEY__: string;
setWorkerUrl(workerUrl);

const ink = "#141a22";
const fallbackStyle: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: "background",
      type: "background",
      paint: { "background-color": "#f4f1ec" },
    },
  ],
};
const empty = { type: "FeatureCollection", features: [] } as const;
const contiguousUs = new LngLatBounds([-124.8, 24.4], [-66.9, 49.4]);
const firstRouteLayer = "routes-alt-casing";

type Insets = { top: number; right: number; bottom: number; left: number };

const prefersReducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Space covered by floating panels, docks and sheets marked data-map-edge. */
function coveredInsets(container: HTMLElement): Insets {
  const box = container.getBoundingClientRect();
  const insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const element of document.querySelectorAll<HTMLElement>(
    "[data-map-edge]",
  )) {
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    switch (element.dataset.mapEdge) {
      case "left":
        insets.left = Math.max(insets.left, rect.right - box.left);
        break;
      case "right":
        insets.right = Math.max(insets.right, box.right - rect.left);
        break;
      case "top":
        insets.top = Math.max(insets.top, rect.bottom - box.top);
        break;
      case "bottom":
        insets.bottom = Math.max(insets.bottom, box.bottom - rect.top);
        break;
    }
  }
  return insets;
}

function viewPadding(container: HTMLElement) {
  const { clientWidth: width, clientHeight: height } = container;
  const covered = coveredInsets(container);
  const margin = Math.min(64, Math.round(Math.min(width, height) * 0.08));
  const padding = {
    top: covered.top + margin,
    right: covered.right + margin,
    bottom: covered.bottom + margin,
    left: covered.left + margin,
  };
  // Keep a usable view when panels cover most of a small screen.
  const spareX = width - padding.left - padding.right - 120;
  const spareY = height - padding.top - padding.bottom - 120;
  if (spareX < 0) {
    padding.left = Math.max(8, padding.left + spareX / 2);
    padding.right = Math.max(8, padding.right + spareX / 2);
  }
  if (spareY < 0) {
    padding.top = Math.max(8, padding.top + spareY / 2);
    padding.bottom = Math.max(8, padding.bottom + spareY / 2);
  }
  return padding;
}

function fitTrip(map: Map, bounds: LngLatBounds | null, animate = false) {
  const container = map.getContainer();
  const target = bounds && !bounds.isEmpty() ? bounds : contiguousUs;
  if (container.clientWidth < 100) return;
  map.fitBounds(target, {
    padding: viewPadding(container),
    maxZoom: 12,
    duration: animate && !prefersReducedMotion() ? 650 : 0,
  });
}

function setUpLayers(map: Map) {
  const labels = map.getStyle().layers.find((layer) => layer.type === "symbol");
  const below = labels?.id;
  map.addSource("truck-routes", {
    type: "geojson",
    data: { ...empty, features: [] },
  });
  map.addSource("truck-checkpoints", {
    type: "geojson",
    data: { ...empty, features: [] },
  });
  const round = { "line-cap": "round", "line-join": "round" } as const;
  map.addLayer(
    {
      id: firstRouteLayer,
      type: "line",
      source: "truck-routes",
      layout: round,
      paint: { "line-color": "#ffffff", "line-width": 7, "line-opacity": 0.9 },
    },
    below,
  );
  map.addLayer(
    {
      id: "routes-alt",
      type: "line",
      source: "truck-routes",
      layout: round,
      paint: {
        "line-color": ["get", "color"],
        "line-width": 3.5,
        "line-opacity": 0.6,
      },
    },
    below,
  );
  map.addLayer(
    {
      id: "route-selected-halo",
      type: "line",
      source: "truck-routes",
      layout: round,
      paint: {
        "line-color": ink,
        "line-width": 13,
        "line-opacity": 0.14,
        "line-blur": 3,
      },
    },
    below,
  );
  map.addLayer(
    {
      id: "route-selected-casing",
      type: "line",
      source: "truck-routes",
      layout: round,
      paint: { "line-color": "#ffffff", "line-width": 9.5 },
    },
    below,
  );
  map.addLayer(
    {
      id: "route-selected",
      type: "line",
      source: "truck-routes",
      layout: round,
      paint: { "line-color": ["get", "color"], "line-width": 6 },
    },
    below,
  );
  map.addLayer({
    id: "route-hit",
    type: "line",
    source: "truck-routes",
    paint: { "line-color": ink, "line-opacity": 0, "line-width": 22 },
  });
  map.addLayer({
    id: "checkpoint-marks",
    type: "circle",
    source: "truck-checkpoints",
    filter: ["==", ["get", "endpoint"], ""],
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 3.5, 9, 6],
      "circle-color": ["get", "color"],
      "circle-stroke-width": 2,
      "circle-stroke-color": "#ffffff",
    },
  });
  map.addLayer({
    id: "active-checkpoint",
    type: "circle",
    source: "truck-checkpoints",
    paint: {
      "circle-radius": 12,
      "circle-color": "rgba(255,255,255,0.35)",
      "circle-stroke-width": 3,
      "circle-stroke-color": ink,
    },
  });
  map.addLayer({
    id: "endpoint-marks",
    type: "circle",
    source: "truck-checkpoints",
    filter: ["!=", ["get", "endpoint"], ""],
    paint: {
      "circle-radius": ["case", ["==", ["get", "endpoint"], "origin"], 7, 8],
      "circle-color": [
        "case",
        ["==", ["get", "endpoint"], "origin"],
        "#ffffff",
        ink,
      ],
      "circle-stroke-width": [
        "case",
        ["==", ["get", "endpoint"], "origin"],
        4,
        3,
      ],
      "circle-stroke-color": [
        "case",
        ["==", ["get", "endpoint"], "origin"],
        ink,
        "#ffffff",
      ],
    },
  });
}

interface Props {
  analysis: Analysis | null;
  routeId: string | null;
  checkpoint: number | null;
  timeZone?: string;
  forecastExpired: boolean;
  recommendedRouteId?: string | null;
  pending: boolean;
  compact: boolean;
  layoutKey: string;
  onSelect: (id: string, checkpoint?: number) => void;
  children?: ReactNode;
}

export function RouteMap({
  analysis,
  routeId,
  checkpoint,
  timeZone,
  forecastExpired,
  recommendedRouteId,
  pending,
  compact,
  layoutKey,
  onSelect,
  children,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<Map | null>(null);
  const tripBounds = useRef<LngLatBounds | null>(null);
  const userMoved = useRef(false);
  const callouts = useRef<{ id: string; element: HTMLElement }[]>([]);
  const interaction = useRef({ routeId, onSelect });
  const [ready, setReady] = useState(false);
  const [frame, setFrame] = useState<{
    corridor: ForecastCorridor;
    hour: number;
  }>();
  const [weatherLayer, setWeatherLayer] = useState<WeatherLayer>("wind");
  const [overlayVisible, setOverlayVisible] = useState(true);
  const corridor = analysis?.corridor ?? null;
  if (frame && frame.corridor !== corridor) setFrame(undefined);
  const hour = frame && frame.corridor === corridor ? frame.hour : 0;
  const [notice, setNotice] = useState(
    __MAPTILER_BROWSER_KEY__ ? "" : "Basemap unavailable",
  );
  const [logoUnavailable, setLogoUnavailable] = useState(false);
  const features = useMemo(
    () => routeFeatures(analysis?.routes ?? []),
    [analysis],
  );
  const bounds = useMemo(() => {
    const result = new LngLatBounds();
    for (const feature of features.lines.features) {
      for (const point of feature.geometry.coordinates)
        result.extend(point as [number, number]);
    }
    return result;
  }, [features]);
  const selectedRoute = analysis?.routes.find((route) => route.id === routeId);
  const tripWindow = selectedRoute
    ? {
        start: selectedRoute.checkpoints[0]?.eta ?? selectedRoute.arrivalAt,
        end: selectedRoute.arrivalAt,
      }
    : null;

  useEffect(() => {
    interaction.current = { routeId, onSelect };
  }, [routeId, onSelect]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    let instance: Map;
    try {
      const style = __MAPTILER_BROWSER_KEY__
        ? "https://api.maptiler.com/maps/dataviz-v4/style.json?" +
          new URLSearchParams({ key: __MAPTILER_BROWSER_KEY__ })
        : fallbackStyle;
      instance = new Map({
        container: element,
        style,
        center: [-96.5, 38.5],
        zoom: 3.4,
        attributionControl: false,
        cooperativeGestures: false,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        maxPitch: 0,
        renderWorldCopies: false,
      });
    } catch {
      setNotice(
        "The interactive map isn’t supported in this browser. Route and checkpoint details are still available.",
      );
      return;
    }
    map.current = instance;
    instance.touchZoomRotate.disableRotation();
    instance.addControl(
      new AttributionControl({ compact: true }),
      "bottom-right",
    );
    const resize = new ResizeObserver(() => {
      instance.resize();
      if (!userMoved.current) fitTrip(instance, tripBounds.current);
    });
    resize.observe(element);
    let fallback = !__MAPTILER_BROWSER_KEY__;
    instance.on("error", () => {
      if (!fallback && !instance.getStyle()?.layers?.length) {
        fallback = true;
        // Layers return on the next style.load; hold effects until then.
        setReady(false);
        instance.setStyle(fallbackStyle, { diff: false });
        setNotice("Basemap temporarily unavailable");
      }
    });
    instance.on("style.load", () => {
      if (instance.getSource("truck-routes")) return;
      setUpLayers(instance);
      setReady(true);
    });
    const markMoved = (event: { originalEvent?: unknown }) => {
      if (event.originalEvent) userMoved.current = true;
    };
    instance.on("dragstart", markMoved);
    instance.on("zoomstart", markMoved);
    const click = (event: MapMouseEvent) => {
      if (!instance.getLayer("checkpoint-marks")) return;
      const point = instance.queryRenderedFeatures(event.point, {
        layers: ["checkpoint-marks", "endpoint-marks"],
      })[0];
      const props = point?.properties;
      if (
        typeof props?.route === "string" &&
        typeof props.index === "number" &&
        props.route === interaction.current.routeId
      ) {
        interaction.current.onSelect(props.route, props.index);
        return;
      }
      const ids = [
        ...new Set(
          instance
            .queryRenderedFeatures(event.point, { layers: ["route-hit"] })
            .map((feature) => feature.properties.route)
            .filter((id): id is string => typeof id === "string"),
        ),
      ];
      const index = ids.indexOf(interaction.current.routeId ?? "");
      const id = ids[(index + 1) % ids.length];
      if (id) interaction.current.onSelect(id);
    };
    const pointer = () => {
      instance.getCanvas().style.cursor = "pointer";
    };
    const release = () => {
      instance.getCanvas().style.cursor = "";
    };
    instance.on("click", click);
    for (const layer of ["route-hit", "checkpoint-marks"]) {
      instance.on("mouseenter", layer, pointer);
      instance.on("mouseleave", layer, release);
    }
    return () => {
      resize.disconnect();
      instance.remove();
      map.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready) return;
    instance.getSource<GeoJSONSource>("truck-routes")?.setData(features.lines);
    instance
      .getSource<GeoJSONSource>("truck-checkpoints")
      ?.setData(features.points);
    tripBounds.current = bounds.isEmpty() ? null : bounds;
    userMoved.current = false;
    fitTrip(instance, tripBounds.current);
  }, [ready, features, bounds]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready || userMoved.current) return;
    // Wait for sheets and panels to finish moving before measuring them.
    const timer = window.setTimeout(
      () => {
        if (!userMoved.current) fitTrip(instance, tripBounds.current, true);
      },
      prefersReducedMotion() ? 0 : 360,
    );
    return () => window.clearTimeout(timer);
  }, [ready, layoutKey]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready) return;
    for (const { element } of callouts.current) element.remove();
    callouts.current = [];
    const routes = analysis?.routes ?? [];
    if (routes.length < 1) return;
    const markers = calloutAnchors(routes).map((anchor, index) => {
      const route = routes[index]!;
      const element = document.createElement("div");
      element.className = "route-callout";
      element.setAttribute("aria-hidden", "true");
      const name = document.createElement("strong");
      name.textContent = routeName(index);
      const time = document.createElement("span");
      time.textContent = duration(route.durationS);
      const tag = document.createElement("span");
      tag.className = "callout-tag";
      tag.textContent = "Recommended";
      element.append(tag, name, time);
      element.addEventListener("click", (event) => {
        event.stopPropagation();
        interaction.current.onSelect(route.id);
      });
      const marker = new Marker({ element, anchor: "bottom", offset: [0, -6] })
        .setLngLat(anchor.coordinates)
        .addTo(instance);
      return { id: route.id, element, marker };
    });
    callouts.current = markers;
    return () => {
      for (const { marker } of markers) marker.remove();
    };
  }, [ready, analysis]);

  useEffect(() => {
    const instance = map.current;
    for (const { id, element } of callouts.current) {
      element.classList.toggle("is-selected", id === routeId);
      element.classList.toggle("is-recommended", id === recommendedRouteId);
      element.style.zIndex = id === routeId ? "3" : "1";
    }
    if (!instance || !ready) return;
    // Hide a callout that overlaps one with higher priority: the selected
    // route first, then the recommendation, then provider order.
    const declutter = () => {
      const ordered = [...callouts.current].sort(
        (a, b) =>
          Number(b.id === routeId) - Number(a.id === routeId) ||
          Number(b.id === recommendedRouteId) -
            Number(a.id === recommendedRouteId),
      );
      const shown: DOMRect[] = [];
      for (const { element } of ordered) {
        element.classList.remove("is-hidden");
        const box = element.getBoundingClientRect();
        const overlaps = shown.some(
          (other) =>
            box.left < other.right + 4 &&
            box.right > other.left - 4 &&
            box.top < other.bottom + 4 &&
            box.bottom > other.top - 4,
        );
        element.classList.toggle("is-hidden", overlaps);
        if (!overlaps) shown.push(box);
      }
    };
    declutter();
    instance.on("moveend", declutter);
    return () => {
      instance.off("moveend", declutter);
    };
  }, [routeId, recommendedRouteId, analysis, ready]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready) return;
    const selected: ExpressionSpecification = [
      "==",
      ["get", "route"],
      routeId ?? "",
    ];
    const other: ExpressionSpecification = [
      "!=",
      ["get", "route"],
      routeId ?? "",
    ];
    instance.setFilter(firstRouteLayer, other);
    instance.setFilter("routes-alt", other);
    for (const layer of [
      "route-selected-halo",
      "route-selected-casing",
      "route-selected",
    ])
      instance.setFilter(layer, selected);
    instance.setFilter("checkpoint-marks", [
      "all",
      selected,
      ["==", ["get", "endpoint"], ""],
    ]);
    instance.setFilter("endpoint-marks", [
      "all",
      selected,
      ["!=", ["get", "endpoint"], ""],
    ]);
    instance.setFilter("active-checkpoint", [
      "all",
      selected,
      ["==", ["get", "index"], checkpoint ?? -1],
    ]);
  }, [ready, routeId, checkpoint]);

  useEffect(() => {
    const instance = map.current;
    const point =
      checkpoint === null ? undefined : selectedRoute?.checkpoints[checkpoint];
    if (!instance || !ready || !point) return;
    const element = instance.getContainer();
    const padding = viewPadding(element);
    const screen = instance.project(point.coordinates);
    const visible =
      screen.x > padding.left &&
      screen.x < element.clientWidth - padding.right &&
      screen.y > padding.top &&
      screen.y < element.clientHeight - padding.bottom;
    if (!visible) {
      instance.easeTo({
        center: point.coordinates,
        padding,
        duration: prefersReducedMotion() ? 0 : 450,
      });
    }
  }, [ready, checkpoint, selectedRoute]);

  useForecastOverlay(map, ready, corridor, weatherLayer, hour, overlayVisible);

  function zoom(by: number) {
    const instance = map.current;
    if (!instance) return;
    userMoved.current = true;
    instance.easeTo({
      zoom: instance.getZoom() + by,
      duration: prefersReducedMotion() ? 0 : 250,
    });
  }

  return (
    <section
      className={`map-stage${corridor ? " has-timeline" : ""}`}
      aria-label="Interactive route map"
      aria-busy={pending}
    >
      <div className="map-canvas" ref={container} />
      <div className="map-controls" data-compact={compact || undefined}>
        <div className="control-group">
          <button
            type="button"
            className="map-control"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => zoom(1)}
          >
            <Plus size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="map-control"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => zoom(-1)}
          >
            <Minus size={18} aria-hidden="true" />
          </button>
        </div>
        {analysis && (
          <button
            type="button"
            className="map-control solo"
            aria-label="Show whole trip"
            title="Show whole trip"
            onClick={() => {
              userMoved.current = false;
              if (map.current) fitTrip(map.current, tripBounds.current, true);
            }}
          >
            <Maximize2 size={17} aria-hidden="true" />
          </button>
        )}
      </div>
      {(pending || notice) && (
        <div
          className={`map-status${pending ? " is-pending" : ""}`}
          role="status"
        >
          {pending && <span className="pulse-dot" aria-hidden="true" />}
          {pending
            ? "Comparing truck routes and checking the forecast…"
            : notice}
        </div>
      )}
      {__MAPTILER_BROWSER_KEY__ && !notice && (
        <a
          className="map-credit"
          href="https://www.maptiler.com/"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="MapTiler"
        >
          {logoUnavailable ? (
            <span>MapTiler</span>
          ) : (
            <img
              src="https://api.maptiler.com/resources/logo.svg"
              alt=""
              onError={() => setLogoUnavailable(true)}
            />
          )}
        </a>
      )}
      {children}
      {corridor && (
        <ForecastTimeline
          corridor={corridor}
          hour={hour}
          layer={weatherLayer}
          visible={overlayVisible}
          zone={timeZone ?? "UTC"}
          expired={forecastExpired}
          compact={compact}
          tripWindow={tripWindow}
          onHour={(next) => setFrame({ corridor, hour: next })}
          onLayer={setWeatherLayer}
          onToggle={() => setOverlayVisible((value) => !value)}
        />
      )}
    </section>
  );
}
