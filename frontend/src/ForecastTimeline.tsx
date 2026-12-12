import {
  ChevronLeft,
  ChevronRight,
  CloudSnow,
  Droplets,
  Eye,
  EyeOff,
  Wind,
} from "lucide-react";
import { useId } from "react";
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

interface Props {
  corridor: ForecastCorridor;
  hour: number;
  layer: WeatherLayer;
  visible: boolean;
  expired?: boolean;
  zone: string;
  onHour: (hour: number) => void;
  onLayer: (layer: WeatherLayer) => void;
  onToggle: () => void;
}

export function ForecastTimeline({
  corridor,
  hour,
  layer,
  visible,
  expired,
  zone,
  onHour,
  onLayer,
  onToggle,
}: Props) {
  const labelId = useId();
  const time = localTime(forecastTime(corridor.anchorAt, hour), zone);
  const style = forecastStyles[layer];
  const known = coverageCells(
    corridor.grid,
    corridor.frames[hour]?.[layer] ?? [],
  );
  return (
    <section className="forecast-panel" aria-labelledby={labelId}>
      <div className="forecast-heading">
        <div>
          <h2 id={labelId}>Forecast timeline</h2>
          <p>
            {expired
              ? "Forecast expired. Analyze the trip for an updated forecast."
              : "Map weather at the selected time. Route risk uses checkpoint arrivals."}
          </p>
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={onToggle}
          aria-label="Weather overlay"
          aria-pressed={visible}
          title={visible ? "Hide overlay" : "Show overlay"}
        >
          {visible ? (
            <Eye size={17} aria-hidden="true" />
          ) : (
            <EyeOff size={17} aria-hidden="true" />
          )}
        </button>
      </div>
      <div className="forecast-toolbar">
        <div
          className="weather-layer-buttons"
          role="group"
          aria-label="Weather variable"
        >
          {forecastLayers.map((variable) => {
            const Icon = layerIcons[variable];
            return (
              <button
                key={variable}
                type="button"
                aria-pressed={variable === layer}
                onClick={() => onLayer(variable)}
              >
                <Icon size={14} aria-hidden="true" />
                {forecastStyles[variable].label}
              </button>
            );
          })}
        </div>
        <output className="forecast-time" aria-live="off">
          <strong>+{hour}h</strong> <span>{time}</span>
        </output>
      </div>
      <div className="forecast-slider">
        <button
          type="button"
          className="icon-button"
          aria-label="Previous forecast hour"
          disabled={hour === 0}
          onClick={() => onHour(hour - 1)}
        >
          <ChevronLeft size={17} aria-hidden="true" />
        </button>
        <div>
          <input
            type="range"
            min="0"
            max={lastForecastHour}
            step="1"
            value={hour}
            aria-label="Forecast hour"
            aria-valuetext={`+${hour} hours, ${time}`}
            onChange={(event) =>
              onHour(boundedHour(Number(event.target.value)))
            }
          />
          <div className="timeline-ticks" aria-hidden="true">
            <span>0h</span>
            <span>12h</span>
            <span>24h</span>
            <span>36h</span>
            <span>48h</span>
          </div>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Next forecast hour"
          disabled={hour === lastForecastHour}
          onClick={() => onHour(hour + 1)}
        >
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      </div>
      <div className="forecast-scale">
        <span>
          {style.label} · {style.unit}
        </span>
        <div className="scale-colors">
          <div
            className="scale-strip"
            style={{
              background: `linear-gradient(to right, ${style.colors.join(", ")})`,
            }}
          />
          <div className="scale-ticks">
            {style.ticks.map((tick) => (
              <span
                key={tick}
                style={{ left: `${(100 * tick) / style.maximum}%` }}
              >
                {tick}
                {tick === style.maximum && "+"}
              </span>
            ))}
          </div>
        </div>
        <span className="missing-swatch">
          <i aria-hidden="true" />
          Missing
        </span>
        <a
          className="forecast-source"
          href="https://open-meteo.com/en/licence"
          target="_blank"
          rel="noopener noreferrer"
        >
          Open-Meteo
        </a>
        {(!known || known < corridor.grid.cells.length || !visible) && (
          <span className="forecast-coverage">
            {!visible
              ? "Overlay hidden"
              : known
                ? "Partial coverage"
                : "No forecast coverage"}
          </span>
        )}
      </div>
    </section>
  );
}
