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
  const options = choices ?? suggestions;
  const expanded = open && options.length > 0;

  useEffect(() => {
    if (choices?.length) input.current?.focus();
  }, [choices]);

  useEffect(() => {
    if (!open || choices || selected || value.trim().length < 3) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setStatus("Searching…");
      void suggest(value.trim(), controller.signal)
        .then((items) => {
          if (controller.signal.aborted) return;
          setSuggestions(items);
          setStatus(
            items.length
              ? ""
              : "No suggestions. You can enter the full address.",
          );
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setStatus(
              "Suggestions unavailable. You can enter the full address.",
            );
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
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
    <div className="field location-field">
      <label htmlFor={id}>{label}</label>
      <div className="input-shell">
        {icon}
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
      <ul
        id={`${id}-options`}
        className="location-options"
        role="listbox"
        aria-label={`${label} suggestions`}
        hidden={!expanded}
      >
        {options.map((item, index) => (
          <li
            id={`${id}-${index}`}
            key={item.id}
            role="option"
            aria-selected={index === active}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => select(item)}
          >
            {item.label}
          </li>
        ))}
      </ul>
      {open && status && !expanded && (
        <p className="field-note" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}
