import {
  AlertTriangle,
  Flag,
  MapPin,
  ShieldCheck,
  Waypoints,
  Wind,
  CloudRain,
  Snowflake,
  X,
} from "lucide-react";
import type { Analysis, Checkpoint, TruckRoute } from "./api";
import {
  duration,
  eligibilityLabels,
  localTime,
  measurement,
  miles,
  number,
  risks,
  riskStyles,
  timeZoneAt,
} from "./trip";

export function RiskLegend() {
  return (
    <ul className="risk-legend" aria-label="Weather risk legend">
      {risks.map((risk) => (
        <li key={risk}>
          <i style={{ backgroundColor: riskStyles[risk].color }} />
          {riskStyles[risk].label}
        </li>
      ))}
    </ul>
  );
}

export function CheckpointDetail({
  point,
  index,
  onClose,
}: {
  point: Checkpoint;
  index: number;
  onClose: () => void;
}) {
  const risk = riskStyles[point.risk];
  const zone = timeZoneAt(point.coordinates);
  return (
    <section className="checkpoint-detail" aria-label="Checkpoint details">
      <header>
        <div>
          <span className="muted">Mile {number(miles(point.distanceM))}</span>
          <h3>Checkpoint {index + 1}</h3>
        </div>
        <button
          className="icon-button"
          onClick={onClose}
          aria-label="Close checkpoint details"
        >
          <X size={17} />
        </button>
      </header>
      <p className="checkpoint-eta">
        {localTime(point.eta, zone)}{" "}
        <span className="muted">
          {point.etaQuality === "section"
            ? "· Section estimate"
            : "· Estimated arrival"}
        </span>
      </p>
      <div className="weather-values">
        <div>
          <Wind size={15} aria-hidden="true" />
          <span>Wind</span>
          <b>
            {measurement(point.weather.windMph)}
            {point.weather.windMph !== null && " mph"}
          </b>
        </div>
        <div>
          <CloudRain size={15} aria-hidden="true" />
          <span>Rain</span>
          <b>
            {measurement(point.weather.rainInPerHour, 2)}
            {point.weather.rainInPerHour !== null && " in/h"}
          </b>
        </div>
        <div>
          <Snowflake size={15} aria-hidden="true" />
          <span>Snow</span>
          <b>
            {measurement(point.weather.snowInPerHour, 2)}
            {point.weather.snowInPerHour !== null && " in/h"}
          </b>
        </div>
      </div>
      <p className="checkpoint-risk">
        <strong>
          <i aria-hidden="true" style={{ backgroundColor: risk.color }} />
          {risk.label}
        </strong>{" "}
        {point.riskExplanation}
      </p>
      {point.etaWindow && (
        <p className="field-note">
          Arrival window {localTime(point.etaWindow.earliestAt, zone)} to{" "}
          {localTime(point.etaWindow.latestAt, zone)}
        </p>
      )}
    </section>
  );
}

function RouteCard({
  route,
  order,
  selected,
  recommended,
  onSelect,
}: {
  route: TruckRoute;
  order: number;
  selected: boolean;
  recommended: boolean;
  onSelect: () => void;
}) {
  const summary = route.riskSummary;
  const endpoint = route.checkpoints.at(-1);
  return (
    <article className={`route-card ${selected ? "is-selected" : ""}`}>
      <button
        className="route-select"
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
      >
        <span className="route-index">{String(order).padStart(2, "0")}</span>
        <span>
          <strong>Route {order}</strong>
          <small>
            {number(miles(route.distanceM), 0)} mi{" "}
            <span aria-hidden="true">·</span> {duration(route.durationS)}
          </small>
        </span>
        {recommended && <span className="recommended-tag">Recommended</span>}
        <span className="selected-radio" aria-hidden="true" />
      </button>
      <div className="route-detail">
        <div className="route-arrival">
          <span>
            <Flag size={13} aria-hidden="true" /> Arrival
          </span>
          <b>
            {endpoint
              ? localTime(route.arrivalAt, timeZoneAt(endpoint.coordinates))
              : "Unavailable"}
          </b>
        </div>
        <div className="risk-bar" aria-hidden="true">
          {risks.map((risk) => (
            <span
              key={risk}
              style={{
                backgroundColor: riskStyles[risk].color,
                flexGrow: summary.milesByRisk[risk],
              }}
            />
          ))}
        </div>
        <dl className="risk-mileage">
          {risks.map((risk) => (
            <div key={risk}>
              <dt>
                <i style={{ backgroundColor: riskStyles[risk].color }} />
                {riskStyles[risk].label}
              </dt>
              <dd>{number(summary.milesByRisk[risk])} mi</dd>
            </div>
          ))}
        </dl>
        <div className="route-metrics">
          <span>
            Average <b>{measurement(summary.averageRisk, 2)}</b>
          </span>
          <span>
            Coverage <b>{number(summary.weatherCoveragePercent, 1)}%</b>
          </span>
        </div>
        <p
          className={
            route.eligibility.eligible
              ? "eligibility ok"
              : "eligibility caution"
          }
        >
          {route.eligibility.eligible ? (
            <ShieldCheck size={14} />
          ) : (
            <AlertTriangle size={14} />
          )}
          {route.eligibility.eligible
            ? "Eligible for recommendation"
            : route.eligibility.reasons
                .map(
                  (reason) =>
                    eligibilityLabels[reason] ?? reason.replaceAll("_", " "),
                )
                .join(" · ")}
        </p>
        {route.notices.length > 0 && (
          <ul className="restriction-list" aria-label="Truck restrictions">
            {route.notices.map((notice, index) => (
              <li key={index}>
                <strong>
                  {notice.severity === "critical" ? "Critical" : "Notice"}
                </strong>
                {" · "}
                {notice.code
                  .replace(/([a-z])([A-Z])/g, "$1 $2")
                  .replaceAll("_", " ")}
              </li>
            ))}
          </ul>
        )}
      </div>
    </article>
  );
}

export function TripResults({
  analysis,
  forecastExpired,
  routeId,
  selectedCheckpoint,
  onSelect,
}: {
  analysis: Analysis | null;
  forecastExpired: boolean;
  routeId: string | null;
  selectedCheckpoint: number | null;
  onSelect: (id: string, checkpoint?: number) => void;
}) {
  const selected = analysis?.routes.find((route) => route.id === routeId);
  return (
    <aside className="results-panel panel" aria-label="Route comparison">
      <header className="panel-heading">
        <Waypoints size={18} aria-hidden="true" />
        <h2>Route comparison</h2>
        {analysis && <span className="count">{analysis.routes.length}</span>}
      </header>
      {!analysis ? (
        <div className="results-empty">
          <Waypoints size={24} aria-hidden="true" />
          <strong>No routes to compare</strong>
          <p>Analyze a trip to compare travel time and weather exposure.</p>
        </div>
      ) : (
        <div className="results-content">
          <div
            className={`recommendation ${analysis.recommendation.routeId && !forecastExpired ? "" : "no-recommendation"}`}
            role="status"
          >
            {analysis.recommendation.routeId && !forecastExpired ? (
              <ShieldCheck size={17} />
            ) : (
              <AlertTriangle size={17} />
            )}
            <div>
              <strong>
                {forecastExpired
                  ? "Trip forecast expired"
                  : analysis.recommendation.routeId
                    ? "Recommended route"
                    : "No eligible recommendation"}
              </strong>
              <p>
                {forecastExpired
                  ? "Analyze again to refresh the route recommendation and checkpoint weather."
                  : analysis.recommendation.explanation}
              </p>
            </div>
          </div>
          {analysis.warnings.length > 0 && (
            <ul className="result-warnings" aria-label="Analysis warnings">
              {analysis.warnings.map((warning, index) => (
                <li key={index}>{warning.message}</li>
              ))}
            </ul>
          )}
          {selected && (
            <label className="checkpoint-picker">
              <MapPin size={15} aria-hidden="true" />
              <span className="sr-only">Inspect checkpoint</span>
              <select
                aria-label="Inspect checkpoint"
                value={selectedCheckpoint ?? ""}
                onChange={(event) =>
                  onSelect(
                    selected.id,
                    event.target.value === ""
                      ? undefined
                      : Number(event.target.value),
                  )
                }
              >
                <option value="">Inspect a checkpoint</option>
                {selected.checkpoints.map((point, index) => (
                  <option key={index} value={index}>
                    {index + 1} · Mile {number(miles(point.distanceM))} ·{" "}
                    {riskStyles[point.risk].label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {analysis.routes.map((route, index) => (
            <RouteCard
              key={route.id}
              route={route}
              order={index + 1}
              selected={route.id === routeId}
              recommended={
                !forecastExpired && route.id === analysis.recommendation.routeId
              }
              onSelect={() => onSelect(route.id)}
            />
          ))}
          <a
            className="forecast-source"
            href="https://open-meteo.com/en/licence"
            target="_blank"
            rel="noopener noreferrer"
          >
            Forecast data · Open-Meteo
          </a>
        </div>
      )}
    </aside>
  );
}
