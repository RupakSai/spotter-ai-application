import {
  ArrowLeft,
  ArrowUpDown,
  CalendarDays,
  CircleAlert,
  Clock3,
  LoaderCircle,
} from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";
import type { Spacing, Suggestion } from "./api";
import { createSuggestionSearch } from "./api";
import { LocationField } from "./LocationField";
import { zoneAbbreviation, zoneLabel } from "./trip";

export interface Place {
  text: string;
  selection?: Suggestion;
}

const spacings: { value: Spacing; hint: string }[] = [
  { value: "10", hint: "Most detail" },
  { value: "25", hint: "Balanced" },
  { value: "50", hint: "Quick overview" },
];

interface Props {
  origin: Place;
  destination: Place;
  date: string;
  time: string;
  weight: string;
  spacing: Spacing;
  zone?: string;
  resolving: boolean;
  pending: boolean;
  slow: boolean;
  error: string;
  fields: Record<string, string>;
  choices: Record<string, Suggestion[]>;
  hasResults: boolean;
  stale: boolean;
  onOrigin: (place: Place) => void;
  onDestination: (place: Place) => void;
  onSwap: () => void;
  onDate: (value: string) => void;
  onTime: (value: string) => void;
  onWeight: (value: string) => void;
  onSpacing: (value: Spacing) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  onBack: () => void;
}

export function TripPlanner(props: Props) {
  const [search] = useState(createSuggestionSearch);
  const {
    origin,
    destination,
    date,
    time,
    weight,
    spacing,
    zone,
    resolving,
    pending,
    slow,
    error,
    fields,
    choices,
    hasResults,
    stale,
  } = props;
  const zoneNote = resolving
    ? "Finding the origin’s time zone…"
    : zone
      ? `Local time in ${zoneLabel(zone)} (${zoneAbbreviation(zone)})`
      : "Departure uses the origin’s time zone";
  const action = pending
    ? "Comparing routes…"
    : error
      ? "Try again"
      : hasResults
        ? "Update routes"
        : "Compare routes";

  return (
    <form
      className="planner"
      onSubmit={props.onSubmit}
      noValidate
      aria-busy={pending}
      aria-labelledby="planner-title"
    >
      <div className="planner-fields">
        <header className="planner-intro">
          {hasResults && !pending && (
            <button type="button" className="back-link" onClick={props.onBack}>
              <ArrowLeft size={15} aria-hidden="true" />
              {stale ? "Back to previous results" : "Back to results"}
            </button>
          )}
          <h1 id="planner-title">Plan a trip</h1>
          <p>Compare truck routes by the weather along the way.</p>
        </header>

        <div className="place-group" role="group" aria-label="Route">
          <LocationField
            label="Origin"
            placeholder="Address or city"
            icon={<span className="dot origin" />}
            search={search}
            value={origin.text}
            selected={Boolean(origin.selection)}
            choices={choices.origin}
            error={fields.origin}
            onChange={(text) => props.onOrigin({ text })}
            onSelect={(selection) =>
              props.onOrigin({ text: selection.label, selection })
            }
          />
          <LocationField
            label="Destination"
            placeholder="Address or city"
            icon={<span className="dot destination" />}
            search={search}
            value={destination.text}
            selected={Boolean(destination.selection)}
            choices={choices.destination}
            error={fields.destination}
            onChange={(text) => props.onDestination({ text })}
            onSelect={(selection) =>
              props.onDestination({ text: selection.label, selection })
            }
          />
          <button
            type="button"
            className="swap-button"
            aria-label="Swap origin and destination"
            title="Swap origin and destination"
            onClick={props.onSwap}
            disabled={!origin.text && !destination.text}
          >
            <ArrowUpDown size={16} aria-hidden="true" />
          </button>
        </div>

        <fieldset className="field-block">
          <legend>Departure</legend>
          <div className="when-fields">
            <label className="input-box" htmlFor="departure-date">
              <CalendarDays size={16} aria-hidden="true" />
              <span className="sr-only">Date</span>
              <input
                type="date"
                id="departure-date"
                value={date}
                aria-invalid={Boolean(fields.departureAt)}
                aria-describedby="zone-note"
                onChange={(event) => props.onDate(event.target.value)}
              />
            </label>
            <label className="input-box" htmlFor="departure-time">
              <Clock3 size={16} aria-hidden="true" />
              <span className="sr-only">Time</span>
              <input
                type="time"
                id="departure-time"
                value={time}
                aria-invalid={Boolean(fields.departureAt)}
                aria-describedby="zone-note"
                onChange={(event) => props.onTime(event.target.value)}
              />
            </label>
          </div>
          <p className="hint" id="zone-note" role="status">
            {zoneNote}
          </p>
          {fields.departureAt && (
            <p className="field-error" role="alert">
              {fields.departureAt}
            </p>
          )}
        </fieldset>

        <div className="field-block">
          <label className="block-label" htmlFor="cargo">
            Cargo weight
          </label>
          <div className="input-box unit">
            <input
              id="cargo"
              inputMode="decimal"
              autoComplete="off"
              value={weight}
              maxLength={10}
              aria-invalid={Boolean(fields.loadLb)}
              aria-describedby="cargo-hint"
              onChange={(event) => props.onWeight(event.target.value)}
            />
            <span aria-hidden="true">lb</span>
          </div>
          {fields.loadLb ? (
            <p className="field-error" id="cargo-hint">
              {fields.loadLb}
            </p>
          ) : (
            <p className="hint" id="cargo-hint">
              Loads over 30,000 lb raise the risk from strong wind.
            </p>
          )}
        </div>

        <fieldset className="field-block">
          <legend>Check the weather every</legend>
          <div className="spacing-options">
            {spacings.map((option) => (
              <label key={option.value}>
                <input
                  type="radio"
                  name="spacing"
                  value={option.value}
                  checked={spacing === option.value}
                  onChange={() => props.onSpacing(option.value)}
                />
                <span>
                  <strong>{option.value} mi</strong>
                  <small aria-hidden="true">{option.hint}</small>
                </span>
              </label>
            ))}
          </div>
          <p className="hint">
            Routecast checks the forecast at these points, for the time your
            truck is expected to get there.
          </p>
        </fieldset>
      </div>

      <div className="planner-footer">
        {error && (
          <div className="form-error" role="alert">
            <CircleAlert size={17} aria-hidden="true" />
            <p>{error}</p>
          </div>
        )}
        {pending && (
          <p className="progress-note" role="status">
            {slow
              ? "Still working. Long trips take a little longer to check."
              : "Finding up to three truck routes and checking the forecast along each one."}
          </p>
        )}
        <div className="planner-actions">
          <button
            className="primary-button"
            type="submit"
            disabled={pending || resolving}
          >
            {pending && (
              <LoaderCircle className="spin" size={18} aria-hidden="true" />
            )}
            {action}
          </button>
          {pending && (
            <button
              className="secondary-button"
              type="button"
              onClick={props.onCancel}
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
