import { CloudOff } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { FormEvent, ReactNode } from "react";
import {
  analyzeTrip,
  ApiError,
  checkHealth,
  resolveOrigin,
  retryHint,
} from "./api";
import type { Analysis, Location, Spacing } from "./api";
import { CheckpointCard } from "./CheckpointCard";
import { routeName } from "./routeSummary";
import { Sheet } from "./Sheet";
import type { Snap } from "./Sheet";
import { TripPlanner } from "./TripPlanner";
import type { Place } from "./TripPlanner";
import { TripResults } from "./TripResults";
import type { TripDetails } from "./TripResults";
import {
  departureDefault,
  departureInstant,
  timeZoneAt,
  validateTrip,
} from "./trip";

const blankPlace: Place = { text: "" };
const RouteMap = lazy(() =>
  import("./RouteMap").then((module) => ({ default: module.RouteMap })),
);
const compactQuery = "(max-width: 899px)";

function useCompactLayout() {
  return useSyncExternalStore(
    (change) => {
      const query = window.matchMedia?.(compactQuery);
      query?.addEventListener("change", change);
      return () => query?.removeEventListener("change", change);
    },
    () => window.matchMedia?.(compactQuery).matches ?? false,
  );
}

function Brand() {
  return (
    <div className="brand">
      <svg viewBox="0 0 28 28" aria-hidden="true" className="brand-mark">
        <rect width="28" height="28" rx="8" />
        <path d="M8.5 19.5c0-4 3-4.5 5.5-5s5.5-1 5.5-5" />
        <circle cx="8.5" cy="19.5" r="2.2" />
        <circle cx="19.5" cy="9.5" r="2.2" />
      </svg>
      <span>Routecast</span>
    </div>
  );
}

export function App() {
  const compact = useCompactLayout();
  const [online, setOnline] = useState<boolean | null>(null);
  const [origin, setOrigin] = useState<Place>(blankPlace);
  const [destination, setDestination] = useState<Place>(blankPlace);
  const [resolved, setResolved] = useState<Location>();
  const [resolving, setResolving] = useState(false);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [weight, setWeight] = useState("35000");
  const [spacing, setSpacing] = useState<Spacing>("25");
  const [pending, setPending] = useState(false);
  const [slow, setSlow] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [choices, setChoices] = useState<
    Record<string, { id: string; label: string }[]>
  >({});
  const [snapshot, setSnapshot] = useState<{
    analysis: Analysis;
    trip: TripDetails;
    receivedAt: number;
  }>();
  const [view, setView] = useState<"plan" | "results">("plan");
  const [snap, setSnap] = useState<Snap>("full");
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
  const showResults = Boolean(snapshot) && view === "results";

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
        if (!controller.signal.aborted) setOnline(response.status === "ok");
      })
      .catch(() => {
        if (!controller.signal.aborted) setOnline(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setSlow(true), 8000);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [pending]);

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
      setError(
        failure.retryAt
          ? `The trip service is busy. ${retryHint(failure.retryAt)}`
          : failure.message,
      );
    } else {
      setError("The trip couldn’t be checked. Please try again.");
    }
    setView("plan");
    setSnap("full");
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

  async function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (request.current || resolving) return;
    const invalid = validateTrip(origin.text, destination.text, weight);
    setFields(invalid);
    setChoices({});
    setError("");
    if (Object.keys(invalid).length) {
      setView("plan");
      return;
    }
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
            "We found the origin. Check the departure time in its local time zone, then compare again.",
        });
        setView("plan");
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
        setView("plan");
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
        trip: {
          origin: location.label,
          destination: destination.selection?.label ?? destination.text.trim(),
          departureAt,
          zone: departureZone,
          weight,
          spacing,
        },
        receivedAt: Date.now(),
      });
      setStale(false);
      setRouteId(result.recommendation.routeId ?? result.routes[0]?.id ?? null);
      setCheckpointIndex(null);
      setView("results");
      setSnap("half");
    } catch (failure) {
      if (!controller.signal.aborted) showApiError(failure);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  }

  const selectRoute = useCallback(
    (id: string, checkpoint?: number) => {
      setRouteId(id);
      setCheckpointIndex(checkpoint ?? null);
      if (checkpoint !== undefined && compact) setSnap("peek");
    },
    [compact],
  );

  const selectedIndex =
    analysis?.routes.findIndex((route) => route.id === routeId) ?? -1;
  const selectedRoute = analysis?.routes[selectedIndex];
  const checkpoint =
    checkpointIndex === null
      ? undefined
      : selectedRoute?.checkpoints[checkpointIndex];

  const planner = (
    <TripPlanner
      origin={origin}
      destination={destination}
      date={date}
      time={time}
      weight={weight}
      spacing={spacing}
      zone={zone}
      resolving={resolving}
      pending={pending}
      slow={slow}
      error={error}
      fields={fields}
      choices={choices}
      hasResults={Boolean(snapshot)}
      stale={stale}
      onOrigin={changeOrigin}
      onDestination={changeDestination}
      onSwap={() => {
        const [nextOrigin, nextDestination] = [destination, origin];
        changeOrigin(nextOrigin);
        setDestination(nextDestination);
      }}
      onDate={(value) => {
        changed();
        hasEditedTime.current = true;
        setDate(value);
      }}
      onTime={(value) => {
        changed();
        hasEditedTime.current = true;
        setTime(value);
      }}
      onWeight={(value) => {
        changed();
        setWeight(value);
      }}
      onSpacing={(value) => {
        changed();
        setSpacing(value);
      }}
      onSubmit={submit}
      onCancel={cancel}
      onBack={() => {
        setView("results");
        setSnap("half");
      }}
    />
  );

  const results = snapshot && (
    <TripResults
      analysis={snapshot.analysis}
      trip={snapshot.trip}
      forecastExpired={forecastExpired}
      stale={stale}
      pending={pending}
      routeId={routeId}
      checkpoint={checkpointIndex}
      onSelect={selectRoute}
      onEdit={() => {
        setView("plan");
        setSnap("full");
      }}
      onRefresh={() => void submit()}
    />
  );

  const serviceNotice = online === false && (
    <p className="service-notice" role="status">
      <CloudOff size={15} aria-hidden="true" />
      Service unavailable. Trip checks may not work right now.
    </p>
  );

  let panel: ReactNode;
  if (compact) {
    panel = (
      <Sheet
        snap={snap}
        onSnap={setSnap}
        label={showResults ? "Trip results" : "Trip planner"}
      >
        {!showResults && <Brand />}
        {serviceNotice}
        {showResults ? results : planner}
      </Sheet>
    );
  } else {
    panel = (
      <section
        className="panel"
        data-map-edge="left"
        aria-label={showResults ? "Trip results" : "Trip planner"}
      >
        <header className="panel-header">
          <Brand />
        </header>
        {serviceNotice}
        <div className="panel-body">{showResults ? results : planner}</div>
      </section>
    );
  }

  return (
    <main
      className={`app${compact ? " is-compact" : ""}${showResults ? " has-results" : ""}`}
      data-view={view}
    >
      <Suspense
        fallback={
          <section className="map-stage" aria-label="Interactive route map">
            <p className="map-status" role="status">
              Loading map…
            </p>
          </section>
        }
      >
        <RouteMap
          analysis={analysis}
          routeId={routeId}
          checkpoint={checkpointIndex}
          timeZone={snapshot?.trip.zone}
          forecastExpired={corridorExpired}
          recommendedRouteId={
            forecastExpired ? null : analysis?.recommendation.routeId
          }
          pending={pending}
          compact={compact}
          layoutKey={`${compact}-${view}-${compact ? snap : ""}`}
          onSelect={selectRoute}
        >
          {checkpoint && checkpointIndex !== null && selectedRoute && (
            <CheckpointCard
              point={checkpoint}
              index={checkpointIndex}
              total={selectedRoute.checkpoints.length}
              routeLabel={routeName(selectedIndex)}
              onClose={() => {
                setCheckpointIndex(null);
                if (compact) setSnap("half");
              }}
              onStep={(next) => setCheckpointIndex(next)}
            />
          )}
        </RouteMap>
      </Suspense>
      {panel}
    </main>
  );
}
