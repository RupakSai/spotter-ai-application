import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  CircleAlert,
  Pencil,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import type { Analysis, Spacing, TruckRoute } from "./api";
import { RiskBadge } from "./RiskBadge";
import {
  checkpointName,
  conditionsText,
  extraMinutes,
  minutesText,
  recommendationHeadline,
  routeName,
  routeOutlook,
  weatherStretches,
} from "./routeSummary";
import {
  clockTime,
  dayAndTime,
  duration,
  eligibilityLabels,
  measurement,
  miles,
  number,
  risks,
  riskStyles,
  roundedMiles,
  timeZoneAt,
} from "./trip";

export interface TripDetails {
  origin: string;
  destination: string;
  departureAt: string;
  zone: string;
  weight: string;
  spacing: Spacing;
}

function RiskStrip({
  route,
  selected,
  onPick,
}: {
  route: TruckRoute;
  selected?: number | null;
  onPick?: (checkpoint: number) => void;
}) {
  const total = route.distanceM || 1;
  return (
    <div
      className={`risk-strip${onPick ? " is-large" : ""}`}
      aria-hidden="true"
    >
      {route.riskSegments.map((segment) => {
        const from = route.checkpoints[segment.fromCheckpoint];
        const to = route.checkpoints[segment.toCheckpoint];
        if (!from || !to) return null;
        const pick =
          to.risk === segment.risk
            ? segment.toCheckpoint
            : segment.fromCheckpoint;
        return (
          <span
            key={segment.fromCheckpoint}
            className={`strip-part risk-${segment.risk}`}
            style={{
              flexGrow: Math.max(0.0001, to.distanceM - from.distanceM),
              backgroundColor:
                segment.risk === "unknown"
                  ? undefined
                  : riskStyles[segment.risk].color,
            }}
            onClick={onPick ? () => onPick(pick) : undefined}
          />
        );
      })}
      {onPick &&
        selected !== null &&
        selected !== undefined &&
        route.checkpoints[selected] && (
          <b
            className="strip-pin"
            style={{
              left: `${(100 * route.checkpoints[selected]!.distanceM) / total}%`,
            }}
          />
        )}
    </div>
  );
}

function Hero({
  analysis,
  expired,
  routeId,
  onSelect,
  onRefresh,
}: {
  analysis: Analysis;
  expired: boolean;
  routeId: string | null;
  onSelect: (id: string) => void;
  onRefresh: () => void;
}) {
  const headline = recommendationHeadline(analysis, expired);
  const route =
    headline.routeIndex === null
      ? undefined
      : analysis.routes[headline.routeIndex];
  const endpoint = route?.checkpoints.at(-1);
  return (
    <section
      className={`hero tone-${headline.tone}`}
      role="status"
      aria-label="Recommendation"
    >
      <p className="eyebrow">
        {headline.tone !== "recommended" && (
          <TriangleAlert size={14} aria-hidden="true" />
        )}
        {headline.eyebrow}
      </p>
      <h2>{headline.title}</h2>
      <p className="hero-summary">{headline.summary}</p>
      {route && (
        <dl className="hero-stats">
          <div>
            <dt>Drive time</dt>
            <dd>{duration(route.durationS)}</dd>
          </div>
          <div>
            <dt>Distance</dt>
            <dd>{number(miles(route.distanceM), 0)} mi</dd>
          </div>
          <div>
            <dt>Arrive</dt>
            <dd>
              {endpoint
                ? clockTime(
                    route.arrivalAt,
                    timeZoneAt(endpoint.coordinates),
                    true,
                  )
                : "Unavailable"}
            </dd>
          </div>
        </dl>
      )}
      {!expired && (
        <p className="hero-why">
          <span>Why</span> {analysis.recommendation.explanation}
        </p>
      )}
      {route && route.id !== routeId && (
        <button
          type="button"
          className="text-button"
          onClick={() => onSelect(route.id)}
        >
          Show {routeName(headline.routeIndex ?? 0)} on the map
          <ArrowRight size={15} aria-hidden="true" />
        </button>
      )}
      {expired && (
        <button type="button" className="secondary-button" onClick={onRefresh}>
          <RefreshCw size={16} aria-hidden="true" />
          Check again
        </button>
      )}
    </section>
  );
}

function RouteOption({
  route,
  index,
  routes,
  selected,
  recommended,
  onSelect,
}: {
  route: TruckRoute;
  index: number;
  routes: TruckRoute[];
  selected: boolean;
  recommended: boolean;
  onSelect: () => void;
}) {
  const outlook = routeOutlook(route);
  const extra = extraMinutes(route, routes);
  return (
    <li>
      <button
        type="button"
        className={`route-option${selected ? " is-selected" : ""}`}
        aria-pressed={selected}
        onClick={onSelect}
      >
        <span className="route-head">
          <span className="route-name">
            <strong>{routeName(index)}</strong>
            {recommended && <span className="tag">Recommended</span>}
          </span>
          <span className="route-time">{duration(route.durationS)}</span>
        </span>
        <span className="route-meta">
          <span className={`outlook tone-${outlook.tone}`}>
            {outlook.tone === "clear" ? (
              <Check size={14} aria-hidden="true" />
            ) : outlook.tone === "blocked" ? (
              <CircleAlert size={14} aria-hidden="true" />
            ) : (
              <AlertTriangle size={14} aria-hidden="true" />
            )}
            {outlook.text}
          </span>
          <span className="route-distance">
            {number(miles(route.distanceM), 0)} mi
            {routes.length > 1 && (
              <> · {extra ? `+${minutesText(extra)}` : "Fastest"}</>
            )}
          </span>
        </span>
        <RiskStrip route={route} />
      </button>
    </li>
  );
}

function RouteDetail({
  route,
  index,
  recommended,
  checkpoint,
  onSelect,
}: {
  route: TruckRoute;
  index: number;
  recommended: boolean;
  checkpoint: number | null;
  onSelect: (checkpoint: number) => void;
}) {
  const stretches = weatherStretches(route);
  const first = route.checkpoints[0];
  const last = route.checkpoints.at(-1);
  const startZone = first ? timeZoneAt(first.coordinates) : "UTC";
  const endZone = last ? timeZoneAt(last.coordinates) : "UTC";
  const summary = route.riskSummary;
  const total = route.checkpoints.length;
  return (
    <section className="route-detail" aria-labelledby={`detail-${route.id}`}>
      <header className="section-head">
        <h3 id={`detail-${route.id}`}>{routeName(index)} along the way</h3>
        {recommended && <span className="section-hint">Recommended</span>}
      </header>
      <div className="journey">
        <div className="journey-ends">
          <span>
            <small>Depart</small>
            {first ? clockTime(first.eta, startZone, true) : "—"}
          </span>
          <span>
            <small>Arrive</small>
            {clockTime(route.arrivalAt, endZone, true)}
          </span>
        </div>
        <RiskStrip route={route} selected={checkpoint} onPick={onSelect} />
        <div className="journey-scale" aria-hidden="true">
          <span>0 mi</span>
          <span>{number(miles(route.distanceM), 0)} mi</span>
        </div>
      </div>

      {route.notices.length > 0 && (
        <div className="callout danger" role="note">
          <CircleAlert size={17} aria-hidden="true" />
          <div>
            <strong>Truck restriction on this route</strong>
            <ul aria-label="Truck restrictions">
              {route.notices.map((notice, noticeIndex) => (
                <li key={noticeIndex}>
                  {notice.severity === "critical" ? "Critical: " : ""}
                  {notice.code
                    .replace(/([a-z])([A-Z])/g, "$1 $2")
                    .replaceAll("_", " ")
                    .toLowerCase()}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <h4 className="subhead">Weather to watch</h4>
      {stretches.length ? (
        <ul className="stretches">
          {stretches.map((stretch) => {
            const start = route.checkpoints[stretch.from]!;
            const end = route.checkpoints[stretch.to]!;
            const focus = route.checkpoints[stretch.focus]!;
            return (
              <li key={`${stretch.from}-${stretch.to}`}>
                <button
                  type="button"
                  aria-current={
                    checkpoint !== null &&
                    checkpoint >= stretch.from &&
                    checkpoint <= stretch.to
                      ? "true"
                      : undefined
                  }
                  onClick={() => onSelect(stretch.focus)}
                >
                  <span
                    className="stretch-bar"
                    aria-hidden="true"
                    style={{
                      background:
                        stretch.risk === "unknown"
                          ? undefined
                          : riskStyles[stretch.risk].color,
                    }}
                  />
                  <span className="stretch-text">
                    <span className="stretch-line">
                      <strong>{riskStyles[stretch.risk].label}</strong>
                      <span className="stretch-miles">
                        Miles {roundedMiles(start.distanceM)}–
                        {roundedMiles(end.distanceM)}
                      </span>
                    </span>
                    <span className="stretch-conditions">
                      {conditionsText(focus)}
                    </span>
                  </span>
                  <span className="stretch-time">
                    {clockTime(focus.eta, timeZoneAt(focus.coordinates))}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="all-clear">
          <Check size={16} aria-hidden="true" />
          Weather stays below every risk threshold on this route.
        </p>
      )}

      <details className="disclosure">
        <summary>
          All checkpoints <span className="count">{total}</span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <ol className="checkpoint-list" aria-label="Checkpoints">
          {route.checkpoints.map((point, pointIndex) => (
            <li key={pointIndex}>
              <button
                type="button"
                aria-current={checkpoint === pointIndex ? "true" : undefined}
                onClick={() => onSelect(pointIndex)}
              >
                <span className="checkpoint-name">
                  {checkpointName(pointIndex, total)}
                </span>
                <span className="checkpoint-mile">
                  Mile {roundedMiles(point.distanceM)}
                </span>
                <span className="checkpoint-time">
                  {clockTime(point.eta, timeZoneAt(point.coordinates))}
                </span>
                <RiskBadge risk={point.risk} quiet />
              </button>
            </li>
          ))}
        </ol>
      </details>

      <details className="disclosure">
        <summary>
          Risk breakdown
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <div className="breakdown">
          <dl className="mileage">
            {risks.map((risk) => (
              <div key={risk}>
                <dt>
                  <RiskBadge risk={risk} quiet />
                </dt>
                <dd>
                  <span
                    className="mileage-bar"
                    aria-hidden="true"
                    style={{
                      width: `${(100 * summary.milesByRisk[risk]) / Math.max(1, miles(route.distanceM))}%`,
                      backgroundColor: riskStyles[risk].color,
                    }}
                  />
                  {number(summary.milesByRisk[risk])} mi
                </dd>
              </div>
            ))}
          </dl>
          <dl className="facts">
            <div>
              <dt>Average risk score</dt>
              <dd>
                {measurement(summary.averageRisk, 2)}
                <small> on a 0 (Low) to 4 (No Travel) scale</small>
              </dd>
            </div>
            <div>
              <dt>Forecast coverage</dt>
              <dd>{number(summary.weatherCoveragePercent, 1)}% of the route</dd>
            </div>
            <div>
              <dt>Recommendation check</dt>
              <dd>
                {route.eligibility.eligible
                  ? "Meets every requirement"
                  : route.eligibility.reasons
                      .map(
                        (reason) =>
                          eligibilityLabels[reason] ??
                          reason.replaceAll("_", " "),
                      )
                      .join(" · ")}
              </dd>
            </div>
          </dl>
          <p className="fine-print">
            Routes are ranked by fewest Severe miles, then fewest High miles,
            then lowest average risk, then shortest drive time.
          </p>
        </div>
      </details>
    </section>
  );
}

export function TripResults({
  analysis,
  trip,
  forecastExpired,
  stale,
  pending,
  routeId,
  checkpoint,
  onSelect,
  onEdit,
  onRefresh,
}: {
  analysis: Analysis;
  trip: TripDetails;
  forecastExpired: boolean;
  stale: boolean;
  pending: boolean;
  routeId: string | null;
  checkpoint: number | null;
  onSelect: (id: string, checkpoint?: number) => void;
  onEdit: () => void;
  onRefresh: () => void;
}) {
  const index = analysis.routes.findIndex((route) => route.id === routeId);
  const selected = analysis.routes[index];
  const recommendedId = forecastExpired
    ? null
    : analysis.recommendation.routeId;
  const weight = Number(trip.weight);
  return (
    <div className="results">
      <h1 className="sr-only">Trip results</h1>
      <section className="trip-summary" aria-label="Trip">
        <ol className="trip-places">
          <li className="origin">{trip.origin}</li>
          <li className="destination">{trip.destination}</li>
        </ol>
        <p className="trip-facts">
          {dayAndTime(trip.departureAt, trip.zone)} ·{" "}
          {Number.isFinite(weight) ? number(weight, 0) : trip.weight} lb ·
          weather every {trip.spacing} mi
        </p>
        <button
          type="button"
          className="icon-text-button"
          onClick={onEdit}
          aria-label="Edit trip"
        >
          <Pencil size={14} aria-hidden="true" />
          Edit
        </button>
      </section>

      {stale && (
        <div className="callout info" role="status">
          <RefreshCw size={16} aria-hidden="true" />
          <div>
            <strong>Trip details changed</strong>
            <p>These results are for the previous trip.</p>
          </div>
          <button
            type="button"
            className="secondary-button small"
            onClick={onRefresh}
            disabled={pending}
          >
            {pending ? "Updating…" : "Update"}
          </button>
        </div>
      )}

      <Hero
        analysis={analysis}
        expired={forecastExpired}
        routeId={routeId}
        onSelect={(id) => onSelect(id)}
        onRefresh={onRefresh}
      />

      {analysis.warnings.length > 0 && (
        <ul className="warnings" aria-label="Analysis notes">
          {analysis.warnings.map((warning, warningIndex) => (
            <li key={warningIndex}>
              <CircleAlert size={15} aria-hidden="true" />
              {warning.message}
            </li>
          ))}
        </ul>
      )}

      <section className="route-options" aria-labelledby="route-options-title">
        <header className="section-head">
          <h3 id="route-options-title">
            {analysis.routes.length === 1
              ? "Route found"
              : `${analysis.routes.length} routes compared`}
          </h3>
          <span className="section-hint">Select to explore</span>
        </header>
        <ul>
          {analysis.routes.map((route, routeIndex) => (
            <RouteOption
              key={route.id}
              route={route}
              index={routeIndex}
              routes={analysis.routes}
              selected={route.id === routeId}
              recommended={route.id === recommendedId}
              onSelect={() => onSelect(route.id)}
            />
          ))}
        </ul>
      </section>

      {selected && (
        <RouteDetail
          key={selected.id}
          route={selected}
          index={index}
          recommended={selected.id === recommendedId}
          checkpoint={checkpoint}
          onSelect={(point) => onSelect(selected.id, point)}
        />
      )}

      <p className="mobile-only forecast-explainer">
        The forecast map shows weather hour by hour. Route advice uses the
        forecast for when you reach each checkpoint.
      </p>
      <footer className="sources">
        Weather{" "}
        <a
          href="https://open-meteo.com/en/licence"
          target="_blank"
          rel="noopener noreferrer"
        >
          Open-Meteo
        </a>{" "}
        · Truck routes HERE · Forecasts can change. Always check conditions
        before you drive.
      </footer>
    </div>
  );
}
