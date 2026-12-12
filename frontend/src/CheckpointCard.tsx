import {
  ChevronLeft,
  ChevronRight,
  CloudRain,
  Snowflake,
  Wind,
  X,
} from "lucide-react";
import { useEffect, useRef } from "react";
import type { Checkpoint } from "./api";
import { checkpointName, mileMarker, riskOrder } from "./routeSummary";
import { dayAndTime, measurement, timeZoneAt } from "./trip";
import { RiskBadge } from "./RiskBadge";

const timingNotes = {
  scheduled: "Estimated arrival",
  span: "Estimated arrival",
  section: "Approximate arrival",
} as const;

function Reading({
  icon: Icon,
  label,
  value,
  unit,
  digits,
  driving,
}: {
  icon: typeof Wind;
  label: string;
  value: number | null;
  unit: string;
  digits: number;
  driving: boolean;
}) {
  return (
    <div className={`reading${driving ? " is-driving" : ""}`}>
      <dt>
        <Icon size={15} aria-hidden="true" />
        {label}
      </dt>
      <dd>
        <b>{measurement(value, digits)}</b>
        {value !== null && <span> {unit}</span>}
      </dd>
    </div>
  );
}

export function CheckpointCard({
  point,
  index,
  total,
  routeLabel,
  onClose,
  onStep,
}: {
  point: Checkpoint;
  index: number;
  total: number;
  routeLabel: string;
  onClose: () => void;
  onStep: (index: number) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const zone = timeZoneAt(point.coordinates);
  const name = checkpointName(index, total);
  const drivers = new Set(
    (point.riskFactors ?? [])
      .filter(
        (factor) =>
          factor.risk === point.risk && riskOrder[point.risk] > riskOrder.low,
      )
      .map((factor) => factor.condition.split("_")[0]),
  );

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section
      className="checkpoint-card"
      aria-label="Checkpoint details"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <header>
        <div>
          <p className="eyebrow">
            {routeLabel} · {mileMarker(point)}
          </p>
          <h3 ref={heading} tabIndex={-1}>
            {name}
          </h3>
        </div>
        <div className="card-actions">
          <button
            type="button"
            className="icon-button ghost"
            aria-label="Previous checkpoint"
            disabled={index === 0}
            onClick={() => onStep(index - 1)}
          >
            <ChevronLeft size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button ghost"
            aria-label="Next checkpoint"
            disabled={index === total - 1}
            onClick={() => onStep(index + 1)}
          >
            <ChevronRight size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button ghost"
            onClick={onClose}
            aria-label="Close checkpoint details"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="checkpoint-when">
        <span className="label">{timingNotes[point.etaQuality]}</span>
        <strong>{dayAndTime(point.eta, zone)}</strong>
        {point.etaWindow && (
          <span className="window">
            Between {dayAndTime(point.etaWindow.earliestAt, zone)} and{" "}
            {dayAndTime(point.etaWindow.latestAt, zone)}
          </span>
        )}
      </div>
      <div className={`checkpoint-risk risk-${point.risk}`}>
        <RiskBadge risk={point.risk} />
        <p>{point.riskExplanation}</p>
      </div>
      <dl className="readings" aria-label="Forecast at arrival">
        <Reading
          icon={Wind}
          label="Wind"
          value={point.weather.windMph}
          unit="mph"
          digits={1}
          driving={drivers.has("wind")}
        />
        <Reading
          icon={CloudRain}
          label="Rain"
          value={point.weather.rainInPerHour}
          unit="in/h"
          digits={2}
          driving={drivers.has("rain")}
        />
        <Reading
          icon={Snowflake}
          label="Snow"
          value={point.weather.snowInPerHour}
          unit="in/h"
          digits={2}
          driving={drivers.has("snow")}
        />
      </dl>
      <p className="card-footnote">
        Forecast for when you’re expected to arrive. Times are local to this
        checkpoint.
      </p>
    </section>
  );
}
