import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import type { CanvasSource, Map } from "maplibre-gl";
import type { ForecastCorridor, WeatherLayer } from "./api";
import { pixelsPerCell, renderForecastPixels } from "./forecast";

const overlayId = "corridor-weather";

function forecastMask(grid: ForecastCorridor["grid"]) {
  if (!grid.mask.length) return null;
  const mask = new Path2D();
  for (const [first, ...points] of grid.mask) {
    if (!first) continue;
    mask.moveTo(first[0] * pixelsPerCell, first[1] * pixelsPerCell);
    for (const [x, y] of points)
      mask.lineTo(x * pixelsPerCell, y * pixelsPerCell);
    mask.closePath();
  }
  return mask;
}

export function useForecastOverlay(
  map: RefObject<Map | null>,
  ready: boolean,
  corridor: ForecastCorridor | null,
  layer: WeatherLayer,
  hour: number,
  visible: boolean,
) {
  const raster = useRef<{
    context: CanvasRenderingContext2D;
    image: ImageData;
    mask: Path2D | null;
  } | null>(null);
  useEffect(() => {
    const instance = map.current;
    if (!instance || !ready || !corridor) return;
    const {
      bounds: [west, south, east, north],
      columns,
      rows,
    } = corridor.grid;
    if (columns <= 0 || rows <= 0 || columns * rows > 3600) return;
    const canvas = document.createElement("canvas");
    canvas.width = columns * pixelsPerCell;
    canvas.height = rows * pixelsPerCell;
    const context = canvas.getContext("2d");
    if (!context) return;
    const image = context.createImageData(canvas.width, canvas.height);
    raster.current = { context, image, mask: forecastMask(corridor.grid) };
    instance.addSource(overlayId, {
      type: "canvas",
      canvas,
      animate: false,
      coordinates: [
        [west, north],
        [east, north],
        [east, south],
        [west, south],
      ],
    });
    instance.addLayer(
      {
        id: overlayId,
        type: "raster",
        source: overlayId,
        paint: { "raster-fade-duration": 0, "raster-opacity": 0.62 },
      },
      // Below every route line so routes stay readable over the weather.
      "routes-alt-casing",
    );
    return () => {
      raster.current = null;
      if (map.current !== instance) return;
      if (instance.getLayer(overlayId)) instance.removeLayer(overlayId);
      if (instance.getSource(overlayId)) instance.removeSource(overlayId);
    };
  }, [map, ready, corridor]);

  useEffect(() => {
    const instance = map.current;
    const source = instance?.getSource<CanvasSource>(overlayId);
    const paint = raster.current;
    if (!instance || !source || !corridor || !paint) return;
    instance.setLayoutProperty(
      overlayId,
      "visibility",
      visible ? "visible" : "none",
    );
    if (!visible) return;
    const stop = () => source.pause();
    const frame = requestAnimationFrame(() => {
      const { context, image, mask } = paint;
      renderForecastPixels(
        corridor.grid,
        corridor.frames[hour]?.[layer] ?? [],
        layer,
        image.data,
      );
      context.putImageData(image, 0, 0);
      if (mask) {
        context.save();
        context.globalCompositeOperation = "destination-in";
        context.fill(mask, "evenodd");
        context.restore();
      }
      instance.once("render", stop);
      source.play();
    });
    return () => {
      cancelAnimationFrame(frame);
      if (
        map.current === instance &&
        instance.getSource(overlayId) === source
      ) {
        instance.off("render", stop);
        source.pause();
      }
    };
  }, [map, ready, corridor, layer, hour, visible]);
}
