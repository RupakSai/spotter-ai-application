import {
  ChevronLeft,
  ChevronRight,
  CloudSnow,
  Droplets,
  Eye,
  EyeOff,
  Pause,
  Play,
  Wind,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ForecastCorridor, WeatherLayer } from "./api";
import {
  boundedHour,
  coverageCells,
  forecastLayers,
  forecastStyles,
  forecastTime,
  lastForecastHour,
} from "./forecast";
import { localTime } from "./trip";

const layerIcons = { wind: Wind, rain: Droplets, snow: CloudSnow };
const thresholdNames = ["Moderate", "High", "Severe", "No Travel"];

interface Props {
  corridor: ForecastCorridor;
  hour: number;
  layer: WeatherLayer;
  visible: boolean;
  expired?: boolean;
  zone: string;
  compact?: boolean;
  tripWindow?: { start: string; end: string } | null;
  onHour: (hour: number) => void;
  onLayer: (layer: WeatherLayer) => void;
  onToggle: () => void;
}

function hourParts(value: string, zone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  return {
    weekday: parts.find((part) => part.type === "weekday")?.value ?? "",
    hour: Number(parts.find((part) => part.type === "hour")?.value ?? 0),
  };
}

function shortClock(value: string, zone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

const markerText = (hour: number) =>
  hour === 12 ? "Noon" : hour < 12 ? `${hour} AM` : `${hour - 12} PM`;

export function ForecastTimeline({
  corridor,
  hour,
  layer,
  visible,
  expired,
  zone,
  compact,
  tripWindow,
  onHour,
  onLayer,
  onToggle,
}: Props) {
  const labelId = useId();
  const noteId = useId();
  const [playing, setPlaying] = useState(false);
  const latest = useRef({ hour, onHour });
  const instant = forecastTime(corridor.anchorAt, hour);
  const time = localTime(instant, zone);
  const style = forecastStyles[layer];
  const known = coverageCells(
    corridor.grid,
    corridor.frames[hour]?.[layer] ?? [],
  );
  const percent = (value: number) => (100 * value) / lastForecastHour;

  useEffect(() => {
    latest.current = { hour, onHour };
  }, [hour, onHour]);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      const { hour: current, onHour: change } = latest.current;
      if (current >= lastForecastHour) {
        setPlaying(false);
        return;
      }
      change(current + 1);
    }, 650);
    return () => window.clearInterval(timer);
  }, [playing]);

  const markers = useMemo(() => {
    const result: { hour: number; text: string; day: boolean }[] = [];
    for (let step = 0; step <= lastForecastHour; step++) {
      const parts = hourParts(forecastTime(corridor.anchorAt, step), zone);
      if (parts.hour === 0)
        result.push({ hour: step, text: parts.weekday, day: true });
      else if (parts.hour % 6 === 0)
        result.push({ hour: step, text: markerText(parts.hour), day: false });
    }
    return result;
  }, [corridor.anchorAt, zone]);

  const band = useMemo(() => {
    if (!tripWindow) return null;
    const anchor = Date.parse(corridor.anchorAt);
    const start = (Date.parse(tripWindow.start) - anchor) / 3600000;
    const end = (Date.parse(tripWindow.end) - anchor) / 3600000;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    const from = Math.max(0, start);
    const to = Math.min(lastForecastHour, end);
    if (to <= from) return null;
    return { from, to };
  }, [corridor.anchorAt, tripWindow]);

  const coverage = !visible
    ? "Overlay hidden"
    : !known
      ? "No forecast coverage"
      : known < corridor.grid.cells.length
        ? "Partial coverage"
        : "";

  return (
    <section
      className={`forecast-dock${compact ? " is-compact" : ""}`}
      aria-labelledby={labelId}
      data-map-edge={compact ? "top" : "bottom"}
    >
      <h2 id={labelId} className="sr-only">
        Forecast timeline
      </h2>
      <div className="dock-row dock-top">
        <div
          className="segmented weather-layers"
          role="group"
          aria-label="Weather layer"
        >
          {forecastLayers.map((variable) => {
            const Icon = layerIcons[variable];
            return (
              <button
                key={variable}
                type="button"
                aria-pressed={variable === layer}
                aria-label={forecastStyles[variable].label}
                onClick={() => onLayer(variable)}
              >
                <Icon size={15} aria-hidden="true" />
                <span className="layer-name">
                  {forecastStyles[variable].label}
                </span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="icon-button ghost"
          onClick={onToggle}
          aria-label="Weather overlay"
          aria-pressed={visible}
          title={visible ? "Hide weather on map" : "Show weather on map"}
        >
          {visible ? (
            <Eye size={17} aria-hidden="true" />
          ) : (
            <EyeOff size={17} aria-hidden="true" />
          )}
        </button>
        <div className="legend" aria-label={`${style.label} legend`}>
          <span className="legend-title">
            {style.label} · {style.unit}
          </span>
          <div className="legend-scale">
            <div
              className="legend-ramp"
              style={{
                background: `linear-gradient(to right, ${style.colors.join(", ")})`,
              }}
            />
            {style.ticks.map((tick, index) => (
              <span
                key={tick}
                className="legend-tick"
                style={{ left: `${(100 * tick) / style.maximum}%` }}
                title={`${thresholdNames[index]} from ${tick} ${style.unit}`}
              >
                {tick}
                {tick === style.maximum && "+"}
              </span>
            ))}
          </div>
          <span className="legend-missing">
            <i aria-hidden="true" />
            No data
          </span>
          {coverage && <span className="coverage-flag">{coverage}</span>}
        </div>
        <output className="forecast-readout" aria-live="off">
          <strong>{shortClock(instant, zone)}</strong>
          <span>{hour === 0 ? "Now" : `+${hour} h`}</span>
        </output>
      </div>
      <div className="dock-row dock-track">
        <button
          type="button"
          className="icon-button ghost play"
          aria-label={playing ? "Pause forecast" : "Play forecast"}
          onClick={() => {
            if (!playing && hour >= lastForecastHour) onHour(0);
            setPlaying(!playing);
          }}
        >
          {playing ? (
            <Pause size={16} aria-hidden="true" />
          ) : (
            <Play size={16} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className="icon-button ghost"
          aria-label="Previous forecast hour"
          disabled={hour === 0}
          onClick={() => onHour(hour - 1)}
        >
          <ChevronLeft size={17} aria-hidden="true" />
        </button>
        <div className="track">
          <div className="track-rail" aria-hidden="true">
            {band && (
              <span
                className="trip-band"
                style={{
                  left: `${percent(band.from)}%`,
                  width: `${percent(band.to - band.from)}%`,
                }}
              />
            )}
            {markers.map((marker) => (
              <i
                key={marker.hour}
                className={marker.day ? "day" : ""}
                style={{ left: `${percent(marker.hour)}%` }}
              />
            ))}
          </div>
          <input
            type="range"
            min="0"
            max={lastForecastHour}
            step="1"
            value={hour}
            aria-label="Forecast hour"
            aria-valuetext={`+${hour} hours, ${time}`}
            aria-describedby={noteId}
            onChange={(event) => {
              setPlaying(false);
              onHour(boundedHour(Number(event.target.value)));
            }}
          />
          <div className="track-labels" aria-hidden="true">
            {markers.map((marker) => (
              <span
                key={marker.hour}
                className={marker.day ? "day" : "minor"}
                style={{ left: `${percent(marker.hour)}%` }}
              >
                {marker.text}
              </span>
            ))}
            {band && (
              <span
                className="trip-label"
                style={{ left: `${percent((band.from + band.to) / 2)}%` }}
              >
                Your trip
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="icon-button ghost"
          aria-label="Next forecast hour"
          disabled={hour === lastForecastHour}
          onClick={() => onHour(hour + 1)}
        >
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      </div>
      <p className={`dock-note${expired ? " is-expired" : ""}`} id={noteId}>
        {expired ? (
          <strong>
            Forecast expired. Run the check again for current weather.
          </strong>
        ) : (
          <span>
            Slide to see the weather hour by hour. Route advice uses the
            forecast for when you reach each checkpoint.
          </span>
        )}
        <a
          href="https://open-meteo.com/en/licence"
          target="_blank"
          rel="noopener noreferrer"
        >
          Open-Meteo
        </a>
      </p>
    </section>
  );
}
