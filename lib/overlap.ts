import { AIRPORTS, flightHours, type Flight } from "./core";
import { fmtDate, parseTime } from "./itinerary";

/** When a flight is in the air, as real moments (ms), and whether they are exact or estimated. */
export type Span = { start: number; end: number; exact: boolean };

const HOUR = 3_600_000;
/** Typed-in flights only have clocks local to their airport; the zone is estimated from longitude, so allow this much slack. */
const SLACK_MS = HOUR;

/** Roughly a place's UTC offset from its longitude (15 degrees per hour). Only used when we have no exact times. */
const offsetMs = (code: string) => Math.round((AIRPORTS[code]?.lngLat[0] ?? 0) / 15) * HOUR;

/** A date plus a local clock at an airport -> a real moment. */
function localMoment(date: string, hm: [number, number], airport: string) {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d, hm[0], hm[1]) - offsetMs(airport);
}

/**
 * Departure and arrival as real moments, so flights in different time zones compare correctly:
 *  - flights from the lookup carry exact UTC moments;
 *  - typed-in flights use the clock time at each airport, turned into a real moment with that airport's (estimated) zone,
 *    and the flight time when no arrival clock was given.
 * Null when the departure time is unknown: such a flight can't be placed on the clock.
 */
export function flightSpan(f: Flight): Span | null {
  if (f.depAt && f.arrAt) {
    const start = Date.parse(f.depAt), end = Date.parse(f.arrAt);
    if (!Number.isNaN(start) && !Number.isNaN(end) && end > start) return { start, end, exact: true };
  }
  const dep = f.time ? parseTime(f.time) : null;
  if (!dep || !AIRPORTS[f.from] || !AIRPORTS[f.to]) return null;
  const start = localMoment(f.date, dep, f.from);
  const arr = f.arrTime ? parseTime(f.arrTime) : null;
  let end = start + flightHours(f) * HOUR;
  if (arr) {
    let e = localMoment(f.date, arr, f.to);
    while (e <= start) e += 24 * HOUR; // lands the next day (or later) at its airport
    if (e - start < 30 * HOUR) end = e;
  }
  return { start, end, exact: false };
}

/**
 * Do two flights overlap? Touching (land at the same minute the next leaves) is fine. When either has only estimated times,
 * the overlap has to be longer than the slack, so a time-zone guess that is an hour off never blocks a flight that is really fine.
 */
export function spansOverlap(a: Span, b: Span) {
  const slack = a.exact && b.exact ? 0 : SLACK_MS;
  return Math.min(a.end, b.end) - Math.max(a.start, b.start) > slack;
}

/**
 * You can only be on one flight at a time. Returns the saved flight the new/edited one clashes with, or null.
 * Cancelled flights never count (on either side), the flight being edited is skipped, and a flight with no
 * departure time can't be compared.
 */
export function overlappingFlight(candidate: Flight, others: Flight[]): Flight | null {
  if (candidate.status === "cancelled") return null;
  const mine = flightSpan(candidate);
  if (!mine) return null;
  for (const o of others) {
    if (o.id === candidate.id || o.status === "cancelled") continue;
    const theirs = flightSpan(o);
    if (theirs && spansOverlap(mine, theirs)) return o;
  }
  return null;
}

/** "DL 1082 · BDL → ATL on Nov 29, 2026" for the message. */
export const describeFlight = (f: Flight) => `${[f.number, `${f.from} → ${f.to}`].filter(Boolean).join(" · ")} on ${fmtDate(f.date)}`;
