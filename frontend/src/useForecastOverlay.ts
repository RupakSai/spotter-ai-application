import { useEffect } from "react";
import type { RefObject } from "react";
import type { CanvasSource, Map } from "maplibre-gl";
import type { ForecastCorridor, WeatherLayer } from "./api";
import { pixelsPerCell, renderForecastPixels } from "./forecast";

const overlayId = "corridor-weather";

export function useForecastOverlay(
  map: RefObject<Map | null>,
  ready: boolean,
  corridor: ForecastCorridor | null,
  layer: WeatherLayer,
  hour: number,
  visible: boolean,
) {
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
        paint: { "raster-fade-duration": 0, "raster-opacity": 0.73 },
      },
      "recommended-outline",
    );
    return () => {
      if (map.current !== instance) return;
      if (instance.getLayer(overlayId)) instance.removeLayer(overlayId);
      if (instance.getSource(overlayId)) instance.removeSource(overlayId);
    };
  }, [map, ready, corridor]);

  useEffect(() => {
    const instance = map.current;
    const source = instance?.getSource<CanvasSource>(overlayId);
    if (!instance || !source || !corridor) return;
    instance.setLayoutProperty(
      overlayId,
      "visibility",
      visible ? "visible" : "none",
    );
    if (!visible) return;
    const stop = () => source.pause();
    const frame = requestAnimationFrame(() => {
      const context = source.getCanvas().getContext("2d");
      if (!context) return;
      const raster = renderForecastPixels(
        corridor.grid,
        corridor.frames[hour]?.[layer] ?? [],
        layer,
      );
      const image = context.createImageData(raster.width, raster.height);
      image.data.set(raster.pixels);
      context.putImageData(image, 0, 0);
      if (corridor.grid.mask.length) {
        context.save();
        context.globalCompositeOperation = "destination-in";
        context.beginPath();
        for (const ring of corridor.grid.mask) {
          const first = ring[0];
          if (!first) continue;
          context.moveTo(first[0] * pixelsPerCell, first[1] * pixelsPerCell);
          for (const [x, y] of ring.slice(1))
            context.lineTo(x * pixelsPerCell, y * pixelsPerCell);
          context.closePath();
        }
        context.fill("evenodd");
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
