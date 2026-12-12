import {
  AttributionControl,
  LngLatBounds,
  Map,
  NavigationControl,
  setWorkerUrl,
} from "maplibre-gl";
import type {
  GeoJSONSource,
  MapMouseEvent,
  StyleSpecification,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { LocateFixed, MapPinned } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Analysis, ForecastCorridor, WeatherLayer } from "./api";
import { ForecastTimeline } from "./ForecastTimeline";
import { routeFeatures } from "./mapData";
import { useForecastOverlay } from "./useForecastOverlay";

declare const __MAPTILER_BROWSER_KEY__: string;
setWorkerUrl(workerUrl);

const baseStyle: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: "background",
      type: "background",
      paint: { "background-color": "#e1e8ee" },
    },
  ],
};
const empty = { type: "FeatureCollection", features: [] } as const;

function fitTrip(map: Map, bounds: LngLatBounds, roomForTimeline: boolean) {
  const { clientWidth, clientHeight } = map.getContainer();
  if (bounds.isEmpty() || clientWidth < 100 || clientHeight < 140) return;
  const margin = Math.min(
    56,
    Math.round(Math.min(clientWidth, clientHeight) * 0.12),
  );
  map.fitBounds(bounds, {
    padding: {
      top: margin,
      left: margin,
      right: margin,
      bottom: roomForTimeline ? Math.min(190, clientHeight * 0.37) : margin,
    },
    maxZoom: 13,
    duration: 0,
  });
}

function setUpLayers(map: Map) {
  map.addSource("truck-routes", {
    type: "geojson",
    data: { ...empty, features: [] },
  });
  map.addSource("truck-checkpoints", {
    type: "geojson",
    data: { ...empty, features: [] },
  });
  map.addLayer({
    id: "recommended-outline",
    type: "line",
    source: "truck-routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": "#244ab2",
      "line-width": 9,
      "line-opacity": 0.45,
      "line-dasharray": [1, 2],
    },
  });
  map.addLayer({
    id: "all-routes",
    type: "line",
    source: "truck-routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": ["get", "color"],
      "line-width": 4,
      "line-opacity": 0.7,
    },
  });
  map.addLayer({
    id: "selected-casing",
    type: "line",
    source: "truck-routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#fff", "line-width": 10 },
  });
  map.addLayer({
    id: "selected-route",
    type: "line",
    source: "truck-routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": 6 },
  });
  map.addLayer({
    id: "route-hit",
    type: "line",
    source: "truck-routes",
    paint: { "line-color": "#19304d", "line-opacity": 0, "line-width": 20 },
  });
  map.addLayer({
    id: "checkpoint-marks",
    type: "circle",
    source: "truck-checkpoints",
    paint: {
      "circle-radius": ["case", ["!=", ["get", "endpoint"], ""], 9, 5],
      "circle-color": [
        "case",
        ["==", ["get", "endpoint"], "origin"],
        "#174bb9",
        ["==", ["get", "endpoint"], "destination"],
        "#192d4c",
        ["get", "color"],
      ],
      "circle-stroke-width": 2,
      "circle-stroke-color": "#fff",
    },
  });
  map.addLayer({
    id: "active-checkpoint",
    type: "circle",
    source: "truck-checkpoints",
    paint: {
      "circle-radius": 11,
      "circle-color": "transparent",
      "circle-stroke-width": 3,
      "circle-stroke-color": "#143d83",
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
  onSelect,
  children,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<Map | null>(null);
  const fit = useRef<{ bounds: LngLatBounds; timeline: boolean } | null>(null);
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
    __MAPTILER_BROWSER_KEY__ ? "" : "Basemap key unavailable",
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

  useEffect(() => {
    interaction.current = { routeId, onSelect };
  }, [routeId, onSelect]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    let instance: Map;
    try {
      const style = __MAPTILER_BROWSER_KEY__
        ? "https://api.maptiler.com/maps/streets-v4/style.json?" +
          new URLSearchParams({ key: __MAPTILER_BROWSER_KEY__ })
        : baseStyle;
      instance = new Map({
        container: element,
        style,
        center: [-96.5, 38.5],
        zoom: 3.6,
        attributionControl: false,
        scrollZoom: false,
        dragRotate: false,
        pitchWithRotate: false,
        maxPitch: 0,
        renderWorldCopies: false,
      });
    } catch {
      setNotice(
        "Interactive map is unavailable in this browser. Route and checkpoint details remain accessible.",
      );
      return;
    }
    map.current = instance;
    instance.addControl(
      new NavigationControl({ showCompass: false }),
      "top-right",
    );
    instance.addControl(
      new AttributionControl({ compact: true }),
      "bottom-right",
    );
    const resize = new ResizeObserver(() => {
      instance.resize();
      if (fit.current)
        fitTrip(instance, fit.current.bounds, fit.current.timeline);
    });
    resize.observe(element);
    let fallback = !__MAPTILER_BROWSER_KEY__;
    instance.on("error", () => {
      if (!fallback && !instance.getStyle()?.layers?.length) {
        fallback = true;
        instance.setStyle(baseStyle, { diff: false });
        setNotice("Basemap temporarily unavailable");
      }
    });
    instance.on("style.load", () => {
      if (instance.getSource("truck-routes")) return;
      setUpLayers(instance);
      setReady(true);
    });
    const click = (event: MapMouseEvent) => {
      if (!instance.getLayer("checkpoint-marks")) return;
      const point = instance.queryRenderedFeatures(event.point, {
        layers: ["checkpoint-marks"],
      })[0];
      const props = point?.properties;
      if (typeof props?.route === "string" && typeof props.index === "number") {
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
    instance.on("click", click);
    return () => {
      resize.disconnect();
      instance.off("click", click);
      instance.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready) return;
    instance.getSource<GeoJSONSource>("truck-routes")?.setData(features.lines);
    instance
      .getSource<GeoJSONSource>("truck-checkpoints")
      ?.setData(features.points);
    fit.current = { bounds, timeline: Boolean(corridor) };
    fitTrip(instance, bounds, Boolean(corridor));
  }, [ready, features, bounds, corridor]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready) return;
    const routeFilter = ["==", "route", routeId ?? ""] as const;
    for (const layer of [
      "selected-route",
      "selected-casing",
      "checkpoint-marks",
    ]) {
      instance.setFilter(layer, [...routeFilter]);
    }
    instance.setFilter("active-checkpoint", [
      "all",
      [...routeFilter],
      ["==", "index", checkpoint ?? -1],
    ]);
    instance.setFilter("recommended-outline", [
      "==",
      "route",
      recommendedRouteId ?? "",
    ]);
  }, [ready, routeId, checkpoint, recommendedRouteId]);

  useForecastOverlay(map, ready, corridor, weatherLayer, hour, overlayVisible);

  return (
    <section
      className={`map-panel${corridor ? " has-timeline" : ""}`}
      aria-label="Interactive route map"
      aria-busy={pending}
    >
      <div className="map-canvas" ref={container} />
      <div className="map-caption">
        <MapPinned size={17} aria-hidden="true" />
        <span>
          {analysis
            ? `${analysis.routes.length} route option${analysis.routes.length === 1 ? "" : "s"}`
            : "Route map"}
        </span>
        {analysis && (
          <button
            className="icon-button fit-button"
            aria-label="Fit all routes"
            title="Fit all routes"
            onClick={() => {
              if (map.current) fitTrip(map.current, bounds, Boolean(corridor));
            }}
          >
            <LocateFixed size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {(pending || notice) && (
        <div className="map-notice" role="status">
          {pending ? "Analyzing trip…" : notice}
        </div>
      )}
      {__MAPTILER_BROWSER_KEY__ && !notice && (
        <a
          className="map-credit"
          href="https://www.maptiler.com/"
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
          onHour={(next) => setFrame({ corridor, hour: next })}
          onLayer={setWeatherLayer}
          onToggle={() => setOverlayVisible((value) => !value)}
        />
      )}
    </section>
  );
}
