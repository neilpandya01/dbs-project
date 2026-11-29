"use client";

import { useId, useMemo, useRef, useState } from "react";
import { AIRLINES, canonicalAirline, airlineLogo } from "@/lib/airlines";
import { AirlineLogo } from "./AirlineLogo";
import { useDropUp } from "@/lib/useDropUp";

const SORTED = [...AIRLINES].sort((a, b) => a.name.localeCompare(b.name));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Airline dropdown built into the app. Opens to every airline, A to Z, each as "Airline name ... logo"; typing narrows it by
 * name or two-character code. An airline that isn't in the catalog can still be used as typed.
 */
export function AirlinePicker({ value, onPick }: { value: string; onPick: (name: string) => void }) {
  const id = useId();
  const field = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const options = useMemo(() => {
    const q = norm(query);
    if (!q) return SORTED;
    const rank = (a: (typeof SORTED)[number]) => {
      const n = norm(a.name);
      if (a.iata.toLowerCase() === q) return 0;
      if (n.startsWith(q)) return 1;
      if (a.name.toLowerCase().split(/[\s-]+/).some((w) => norm(w).startsWith(q))) return 2;
      if (n.includes(q)) return 3;
      return 99;
    };
    return SORTED.map((a) => [a, rank(a)] as const).filter(([, r]) => r < 99).sort((x, y) => x[1] - y[1]).map(([a]) => a);
  }, [query]);

  const typed = query.trim();
  const canUseTyped = typed && !options.some((a) => a.name.toLowerCase() === typed.toLowerCase());
  // a name that isn't in the catalog goes last, so Enter always picks the best catalog match first
  const rows = [...options.map((a) => ({ ...a, custom: false })), ...(canUseTyped ? [{ name: canonicalAirline(typed) ?? typed, iata: "", logo: null, custom: true }] : [])];
  const up = useDropUp(field, open, rows.length + query);
  const current = airlineLogo(value);

  const choose = (name: string) => { onPick(name); setQuery(""); setOpen(false); };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, rows.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && open) { e.preventDefault(); if (rows[active]) choose(rows[active].name); }
    else if (e.key === "Escape" && open) { e.preventDefault(); setOpen(false); setQuery(""); }
  };

  return (
    <div className="combo">
      <label htmlFor={id}><span>Airline <small>optional</small></span></label>
      <div className="combo-field" ref={field}>
        <input
          id={id}
          className={`input${current && !open ? " has-logo" : ""}`}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          autoComplete="off"
          placeholder="Choose or search"
          value={open ? query : value}
          onFocus={() => { setOpen(true); setQuery(""); setActive(0); }}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(0); }}
          onBlur={() => setTimeout(() => { setOpen(false); setQuery(""); }, 150)}
          onKeyDown={onKey}
          maxLength={60}
        />
        {current && !open && <span className="combo-logo"><AirlineLogo airline={current} size={24} /></span>}
        {open && (
          <ul className={`combo-list${up ? " up" : ""}`} id={`${id}-list`} role="listbox" aria-label="Airlines">
            {value && !query && (
              <li className="combo-opt" role="option" aria-selected={false} onMouseDown={(e) => { e.preventDefault(); choose(""); }}>
                <span>Clear airline</span>
              </li>
            )}
            {rows.length === 0 && <li className="combo-empty">No airline matches “{typed}”.</li>}
            {rows.map((a, i) => (
              <li
                key={a.custom ? "custom" : a.iata}
                role="option"
                aria-selected={a.name === value}
                className={`combo-opt${i === active ? " active" : ""}`}
                ref={(el) => { if (el && i === active) el.scrollIntoView({ block: "nearest" }); }}
                onMouseDown={(e) => { e.preventDefault(); choose(a.name); }}
                onMouseEnter={() => setActive(i)}
              >
                <span>{a.custom ? <>Use “{a.name}”</> : a.name}</span>
                {!a.custom && <AirlineLogo airline={a} size={28} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
