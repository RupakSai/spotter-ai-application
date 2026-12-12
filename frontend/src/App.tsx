import {
  CircleDot,
  Clock3,
  Gauge,
  MapPin,
  Route,
  Search,
  Truck,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { FormEvent } from "react";
import { analyzeTrip, ApiError, checkHealth, resolveOrigin } from "./api";
import type { Analysis, Location, Spacing, Suggestion } from "./api";
import { LocationField } from "./LocationField";
import { CheckpointDetail, RiskLegend, TripResults } from "./TripResults";
import {
  departureDefault,
  departureInstant,
  timeZoneAt,
  validateTrip,
  zoneLabel,
} from "./trip";

interface Place {
  text: string;
  selection?: Suggestion;
}

const blankPlace: Place = { text: "" };
const RouteMap = lazy(() =>
  import("./RouteMap").then((module) => ({ default: module.RouteMap })),
);

export function App() {
  const [health, setHealth] = useState("Connecting…");
  const [origin, setOrigin] = useState<Place>(blankPlace);
  const [destination, setDestination] = useState<Place>(blankPlace);
  const [resolved, setResolved] = useState<Location>();
  const [resolving, setResolving] = useState(false);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [weight, setWeight] = useState("35000");
  const [spacing, setSpacing] = useState<Spacing>("25");
  const [pending, setPending] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [choices, setChoices] = useState<Record<string, Suggestion[]>>({});
  const [snapshot, setSnapshot] = useState<{
    analysis: Analysis;
    zone: string;
    receivedAt: number;
  }>();
  const [forecastClock, setForecastClock] = useState(0);
  const [routeId, setRouteId] = useState<string | null>(null);
  const [checkpointIndex, setCheckpointIndex] = useState<number | null>(null);
  const request = useRef<AbortController | null>(null);
  const hasEditedTime = useRef(false);
  const zone = resolved ? timeZoneAt(resolved.coordinates) : undefined;
  const analysis = snapshot?.analysis ?? null;
  const currentTime = Math.max(snapshot?.receivedAt ?? 0, forecastClock);
  const routeExpiry = Date.parse(analysis?.expiresAt ?? "");
  const corridorExpiry = Date.parse(analysis?.corridor?.expiresAt ?? "");
  const forecastExpired = routeExpiry <= currentTime;
  const corridorExpired = corridorExpiry <= currentTime;

  useEffect(() => {
    const next = Math.min(
      ...[routeExpiry, corridorExpiry].filter((expiry) => expiry > currentTime),
    );
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(
      () => setForecastClock(Date.now()),
      Math.max(1, next - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [corridorExpiry, currentTime, routeExpiry]);

  useEffect(() => {
    const controller = new AbortController();
    void checkHealth(controller.signal)
      .then((response) => {
        if (!controller.signal.aborted)
          setHealth(
            response.status === "ok" ? "Service online" : "Service unavailable",
          );
      })
      .catch(() => {
        if (!controller.signal.aborted) setHealth("Service unavailable");
      });
    return () => controller.abort();
  }, []);

  useEffect(() => () => request.current?.abort(), []);

  const updateZone = useCallback((location: Location) => {
    setResolved(location);
    if (!hasEditedTime.current) {
      const defaults = departureDefault(timeZoneAt(location.coordinates));
      setDate(defaults.date);
      setTime(defaults.time);
    }
  }, []);

  const showApiError = useCallback((failure: unknown) => {
    if (failure instanceof ApiError) {
      setFields(failure.fields);
      if (failure.suggestions.length) {
        const ambiguous =
          "destination" in failure.fields ? "destination" : "origin";
        setChoices({ [ambiguous]: failure.suggestions });
      }
      setError(failure.message);
    } else {
      setError("The trip could not be analyzed. Please try again.");
    }
  }, []);

  useEffect(() => {
    const selection = origin.selection;
    if (!selection) return;
    const controller = new AbortController();
    void resolveOrigin(selection.label, selection.id, controller.signal)
      .then((location) => {
        if (!controller.signal.aborted) updateZone(location);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) showApiError(failure);
      })
      .finally(() => {
        if (!controller.signal.aborted) setResolving(false);
      });
    return () => controller.abort();
  }, [origin.selection, updateZone, showApiError]);

  function cancel() {
    request.current?.abort();
    request.current = null;
    setPending(false);
  }

  function changed() {
    cancel();
    setError("");
    setFields({});
    setChoices({});
    if (analysis) setStale(true);
  }

  function changeOrigin(place: Place) {
    changed();
    setOrigin(place);
    setResolved(undefined);
    setResolving(Boolean(place.selection));
  }

  function changeDestination(place: Place) {
    changed();
    setDestination(place);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || resolving) return;
    const invalid = validateTrip(origin.text, destination.text, weight);
    setFields(invalid);
    setChoices({});
    setError("");
    if (Object.keys(invalid).length) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      const location =
        resolved ??
        (await resolveOrigin(
          origin.text.trim(),
          origin.selection?.id,
          controller.signal,
        ));
      if (controller.signal.aborted) return;
      if (!resolved) updateZone(location);
      if (!resolved && (!date || !time)) {
        setFields({
          departureAt:
            "Review the departure time in the resolved origin time zone.",
        });
        return;
      }
      const departureZone = timeZoneAt(location.coordinates);
      let departureAt: string;
      try {
        departureAt = departureInstant(date, time, departureZone);
      } catch (failure) {
        setFields({
          departureAt:
            failure instanceof Error
              ? failure.message
              : "Choose a valid departure.",
        });
        return;
      }
      const params = new URLSearchParams({
        originId: location.id,
        departureAt,
        loadLb: weight,
        spacingMiles: spacing,
        includeCorridor: "1",
      });
      params.set(
        destination.selection ? "destinationId" : "destinationAddress",
        destination.selection?.id ?? destination.text.trim(),
      );
      const result = await analyzeTrip(params, controller.signal);
      if (controller.signal.aborted) return;
      setSnapshot({
        analysis: result,
        zone: departureZone,
        receivedAt: Date.now(),
      });
      setStale(false);
      setRouteId(result.recommendation.routeId ?? result.routes[0]?.id ?? null);
      setCheckpointIndex(null);
    } catch (failure) {
      if (!controller.signal.aborted) showApiError(failure);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  }

  const selectRoute = useCallback((id: string, checkpoint?: number) => {
    setRouteId(id);
    setCheckpointIndex(checkpoint ?? null);
  }, []);

  const selectedRoute = analysis?.routes.find((route) => route.id === routeId);
  const checkpoint =
    checkpointIndex === null
      ? undefined
      : selectedRoute?.checkpoints[checkpointIndex];

  return (
    <>
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark">
            <Route size={22} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <span className="brand-name">Routecast</span>
          <span className="workspace-label">Trip workspace</span>
        </div>
        <div className="service-status" role="status">
          <span className={health === "Service online" ? "online" : ""} />
          {health}
        </div>
      </header>

      <main className="workspace" aria-label="Trip workspace">
        <aside className="planner-panel panel" aria-label="Trip planner">
          <header className="panel-heading">
            <Truck size={19} aria-hidden="true" />
            <h1>Plan a trip</h1>
          </header>
          <form
            className="planner-form"
            onSubmit={submit}
            noValidate
            aria-busy={pending}
          >
            <div className="route-fields">
              <LocationField
                label="Origin"
                placeholder="Address or city"
                icon={<CircleDot size={16} aria-hidden="true" />}
                value={origin.text}
                selected={Boolean(origin.selection)}
                choices={choices.origin}
                error={fields.origin}
                onChange={(text) => changeOrigin({ text })}
                onSelect={(selection) =>
                  changeOrigin({ text: selection.label, selection })
                }
              />
              <LocationField
                label="Destination"
                placeholder="Address or city"
                icon={<MapPin size={16} aria-hidden="true" />}
                value={destination.text}
                selected={Boolean(destination.selection)}
                choices={choices.destination}
                error={fields.destination}
                onChange={(text) => changeDestination({ text })}
                onSelect={(selection) =>
                  changeDestination({ text: selection.label, selection })
                }
              />
            </div>
            <div className="planner-section departure-section">
              <div className="section-label">
                <Clock3 size={15} aria-hidden="true" />
                <h2>Departure</h2>
              </div>
              <div className="departure-fields">
                <div className="field">
                  <label htmlFor="departure-date">Date</label>
                  <input
                    type="date"
                    id="departure-date"
                    value={date}
                    aria-invalid={Boolean(fields.departureAt)}
                    onChange={(event) => {
                      changed();
                      hasEditedTime.current = true;
                      setDate(event.target.value);
                    }}
                  />
                </div>
                <div className="field">
                  <label htmlFor="departure-time">Time</label>
                  <input
                    type="time"
                    id="departure-time"
                    value={time}
                    aria-invalid={Boolean(fields.departureAt)}
                    onChange={(event) => {
                      changed();
                      hasEditedTime.current = true;
                      setTime(event.target.value);
                    }}
                  />
                </div>
              </div>
              <p className="zone-note" role="status" title={zone}>
                {resolving
                  ? "Finding origin time zone…"
                  : zone
                    ? `Origin time zone · ${zoneLabel(zone)}`
                    : "Departure uses the origin’s time zone"}
              </p>
              {fields.departureAt && (
                <p className="field-error" role="alert">
                  {fields.departureAt}
                </p>
              )}
            </div>
            <div className="planner-section">
              <div className="section-label">
                <Gauge size={15} aria-hidden="true" />
                <h2>Trip settings</h2>
              </div>
              <div className="field">
                <label htmlFor="cargo">Cargo weight</label>
                <div className="input-shell cargo-shell">
                  <input
                    id="cargo"
                    inputMode="decimal"
                    value={weight}
                    maxLength={10}
                    aria-invalid={Boolean(fields.loadLb)}
                    onChange={(event) => {
                      changed();
                      setWeight(event.target.value);
                    }}
                  />
                  <span>lb</span>
                </div>
                {fields.loadLb && (
                  <p className="field-error">{fields.loadLb}</p>
                )}
              </div>
              <fieldset className="spacing">
                <legend>Checkpoints every</legend>
                <div className="option-group">
                  {(["10", "25", "50"] as const).map((option) => (
                    <label key={option}>
                      <input
                        type="radio"
                        name="spacing"
                        value={option}
                        checked={spacing === option}
                        onChange={() => {
                          changed();
                          setSpacing(option);
                        }}
                      />
                      <span>{option} mi</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}
            <div className="planner-actions">
              <button
                className="primary-button"
                type="submit"
                disabled={pending || resolving}
              >
                <Search size={16} aria-hidden="true" />
                {pending
                  ? "Analyzing routes…"
                  : error
                    ? "Retry analysis"
                    : "Analyze routes"}
              </button>
              {pending && (
                <button className="text-button" type="button" onClick={cancel}>
                  Cancel
                </button>
              )}
              {stale && (
                <p className="field-note" role="status">
                  Trip details changed. Analyze to refresh the displayed routes.
                </p>
              )}
            </div>
          </form>
          <div className="legend-panel">
            <h2>Weather risk</h2>
            <RiskLegend />
          </div>
        </aside>
        <Suspense
          fallback={
            <section className="map-panel" aria-label="Interactive route map">
              <p className="map-caption" role="status">
                Loading map…
              </p>
            </section>
          }
        >
          <RouteMap
            analysis={analysis}
            routeId={routeId}
            checkpoint={checkpointIndex}
            timeZone={snapshot?.zone}
            forecastExpired={corridorExpired}
            recommendedRouteId={
              forecastExpired ? null : analysis?.recommendation.routeId
            }
            pending={pending}
            onSelect={selectRoute}
          >
            {checkpoint && checkpointIndex !== null && (
              <CheckpointDetail
                point={checkpoint}
                index={checkpointIndex}
                onClose={() => setCheckpointIndex(null)}
              />
            )}
          </RouteMap>
        </Suspense>
        <TripResults
          analysis={analysis}
          forecastExpired={forecastExpired}
          routeId={routeId}
          selectedCheckpoint={checkpointIndex}
          onSelect={selectRoute}
        />
      </main>
    </>
  );
}
