import { LoaderCircle, MapPin, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { Suggestion } from "./api";
import { ApiError, retryHint } from "./api";

interface Props {
  label: string;
  placeholder: string;
  value: string;
  selected: boolean;
  error?: string;
  choices?: Suggestion[];
  icon: ReactNode;
  search: (query: string, signal: AbortSignal) => Promise<Suggestion[]>;
  onChange: (value: string) => void;
  onSelect: (suggestion: Suggestion) => void;
}

/** Splits "Baltimore, MD, USA" into a place name and its region. */
function placeParts(label: string) {
  const comma = label.indexOf(",");
  return comma < 0
    ? { name: label, region: "" }
    : { name: label.slice(0, comma), region: label.slice(comma + 1).trim() };
}

export function LocationField({
  label,
  placeholder,
  value,
  selected,
  error,
  choices,
  icon,
  search,
  onChange,
  onSelect,
}: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const query = value.trim();
  const [requestedQuery, setRequestedQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<"empty" | "failed">();
  const [retryAt, setRetryAt] = useState<number>();
  const [searching, setSearching] = useState(false);
  const options = choices ?? (query === requestedQuery ? suggestions : []);
  const expanded = open && options.length > 0;
  const showStatus =
    query === requestedQuery && status && !choices && !selected;

  useEffect(() => {
    if (choices?.length) {
      input.current?.focus();
      setOpen(true);
    }
  }, [choices]);

  useEffect(() => {
    if (retryAt === undefined) return;
    const deadline = retryAt;
    let timer: number;
    function wait() {
      const remaining = deadline - Date.now();
      if (remaining <= 0) setRetryAt(undefined);
      else timer = window.setTimeout(wait, Math.min(remaining, 2_147_483_647));
    }
    wait();
    return () => window.clearTimeout(timer);
  }, [retryAt]);

  useEffect(() => {
    if (choices || selected || query.length < 3 || requestedQuery !== query)
      return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      void search(query, controller.signal)
        .then((items) => {
          if (controller.signal.aborted) return;
          setSuggestions(items);
          setStatus(items.length ? undefined : "empty");
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setRetryAt(error instanceof ApiError ? error.retryAt : undefined);
          setStatus("failed");
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 400);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      setSearching(false);
    };
  }, [query, requestedQuery, selected, choices, revision, search]);

  function resetSearch(next: string) {
    setRequestedQuery(next);
    setSuggestions([]);
    setStatus(undefined);
    setRetryAt(undefined);
    setActive(-1);
  }

  function select(item: Suggestion) {
    onSelect(item);
    setOpen(false);
    resetSearch("");
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && open) {
      setOpen(false);
      setActive(-1);
      return;
    }
    if (!options.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActive((current) =>
        event.key === "ArrowDown"
          ? Math.min(current + 1, options.length - 1)
          : current <= 0
            ? options.length - 1
            : current - 1,
      );
    } else if (expanded && event.key === "Enter") {
      const option = options[active];
      if (!option) return;
      event.preventDefault();
      select(option);
    }
  }

  return (
    <div
      className={`place-field${error ? " has-error" : ""}${expanded ? " is-open" : ""}`}
    >
      <span className="place-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="place-input">
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          ref={input}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={`${id}-options`}
          aria-activedescendant={
            expanded && active >= 0 ? `${id}-${active}` : undefined
          }
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="next"
          placeholder={placeholder}
          value={value}
          maxLength={128}
          onFocus={() => {
            setOpen(true);
            if (requestedQuery !== query) resetSearch(query);
          }}
          onBlur={() => {
            setOpen(false);
            setActive(-1);
          }}
          onKeyDown={navigate}
          onChange={(event) => {
            setOpen(true);
            const next = event.target.value.trim();
            if (next !== requestedQuery) resetSearch(next);
            onChange(event.target.value);
          }}
        />
      </div>
      {searching ? (
        <LoaderCircle
          className="place-trailing spin"
          size={16}
          aria-hidden="true"
        />
      ) : (
        value && (
          <button
            type="button"
            className="place-trailing clear"
            aria-label={`Clear ${label.toLowerCase()}`}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              resetSearch("");
              onChange("");
              input.current?.focus();
            }}
          >
            <X size={15} aria-hidden="true" />
          </button>
        )
      )}
      <ul
        id={`${id}-options`}
        className="suggestions"
        role="listbox"
        aria-label={`${label} suggestions`}
        hidden={!expanded}
      >
        {options.map((item, index) => {
          const parts = placeParts(item.label);
          return (
            <li
              id={`${id}-${index}`}
              key={item.id}
              role="option"
              aria-selected={index === active}
              aria-label={item.label}
              onPointerDown={(event) => event.preventDefault()}
              onPointerEnter={() => setActive(index)}
              onClick={() => select(item)}
            >
              <MapPin size={16} aria-hidden="true" />
              <span>
                <strong>{parts.name}</strong>
                {parts.region && <small>{parts.region}</small>}
              </span>
            </li>
          );
        })}
      </ul>
      {showStatus && (open || status === "failed") && (
        <div className="suggestion-status">
          <p role="status">
            {status === "empty"
              ? "No suggestions. You can enter the full address."
              : `Address suggestions are temporarily unavailable.${retryAt ? ` ${retryHint(retryAt)}` : ""}`}
          </p>
          {status === "failed" && (
            <button
              type="button"
              disabled={retryAt !== undefined}
              onClick={() => {
                resetSearch(query);
                setRevision((previous) => previous + 1);
                input.current?.focus();
              }}
            >
              Retry {label.toLowerCase()} suggestions
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="field-error place-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}
