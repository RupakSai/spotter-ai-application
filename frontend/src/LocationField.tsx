import { LoaderCircle, MapPin, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { Suggestion } from "./api";
import { suggest } from "./api";

interface Props {
  label: string;
  placeholder: string;
  value: string;
  selected: boolean;
  error?: string;
  choices?: Suggestion[];
  icon: ReactNode;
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
  onChange,
  onSelect,
}: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const [status, setStatus] = useState("");
  const [searching, setSearching] = useState(false);
  const options = choices ?? suggestions;
  const expanded = open && options.length > 0;

  useEffect(() => {
    if (choices?.length) {
      input.current?.focus();
      setOpen(true);
    }
  }, [choices]);

  useEffect(() => {
    if (!open || choices || selected || value.trim().length < 3) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      void suggest(value.trim(), controller.signal)
        .then((items) => {
          if (controller.signal.aborted) return;
          setSuggestions(items);
          setStatus(
            items.length
              ? ""
              : "No suggestions. You can still use the full address.",
          );
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setStatus(
              "Suggestions unavailable. You can still use the full address.",
            );
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      setSearching(false);
    };
  }, [value, selected, open, choices]);

  function select(item: Suggestion) {
    onSelect(item);
    setOpen(false);
    setSuggestions([]);
    setStatus("");
    setActive(-1);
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
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            setActive(-1);
          }}
          onKeyDown={navigate}
          onChange={(event) => {
            setOpen(true);
            setSuggestions([]);
            setStatus("");
            setActive(-1);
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
      {open && status && !expanded && (
        <p className="suggestion-status" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="field-error place-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}
