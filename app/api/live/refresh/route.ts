import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { callsignCandidates, flightWindow, inWindow, parseSightings, pickCurrent, pickSighting, step, type FlightRow, type Sighting, type State } from "../../../../supabase/functions/_shared/tracker.ts";

/**
 * "Where is my friends' plane right now?" (and yours, if you are on a flight), answered on the spot. The Map calls this when it opens, so a friend
 * who is already in the air shows at their real position straight away instead of waiting for the next
 * scheduled tracker run. For each friend flight that could be in the air, it asks adsb.fi once (by hex code, then
 * registration, then callsign) and, if the aircraft is flying, saves its position where the Map reads it.
 * Hidden and cancelled flights are never looked at. Returns a short note per flight so a miss can be explained.
 */
const ADSB = "https://opendata.adsb.fi/api/v2";
const MAX_FLIGHTS = 8;
const RECENT_MS = 10_000; // don't ask again about a flight asked about this recently
const PER_USER_COOLDOWN_S = 15; // one refresh per person per this many seconds (stops looping clients hammering adsb.fi)

export const maxDuration = 60; // up to 8 flights x 3 requests x ~1.1 s each

type Note = { flight: string; result: string };

export async function POST() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  const db = supabaseAdmin();

  const { data: claimed, error: claimError } = await db.rpc("live_claim_refresh", { p_user: userId, p_seconds: PER_USER_COOLDOWN_S });
  if (claimError) return NextResponse.json({ error: "Refresh unavailable" }, { status: 503 });
  if (!claimed) return NextResponse.json({ checked: 0, provider: "unknown", notes: [], throttled: true }, { status: 429, headers: { "Retry-After": String(PER_USER_COOLDOWN_S) } });
  const now = Date.now();

  const { data: ships } = await db.from("friendships").select("requester,addressee").eq("status", "accepted").or(`requester.eq.${userId},addressee.eq.${userId}`);
  const friends = (ships ?? []).map((s) => (s.requester === userId ? s.addressee : s.requester) as string);

  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const { data: rows } = await db
    .from("flights")
    .select("id,user_id,flown_on,dep_time,flight_number,registration,from_airport,to_airport,dep_at,arr_at,hidden")
    .in("user_id", [...friends, userId])
    .or("status.is.null,status.neq.cancelled")
    .gte("flown_on", day(now - 86_400_000))
    .lte("flown_on", day(now + 86_400_000));
  // friends' flights never include hidden ones; your own are always followed
  const all = ((rows ?? []) as (FlightRow & { hidden?: boolean })[]).filter((f) => f.user_id === userId || !f.hidden);
  if (all.length === 0) return NextResponse.json({ checked: 0, notes: [] });

  const codes = [...new Set(all.flatMap((f) => [f.from_airport, f.to_airport]))];
  // elevation_ft arrives with a later migration; until it exists, ask without it and treat every field as unknown height
  let aps: { code: string; lat: number; lon: number; elevation_ft?: number | null }[] | null = (await db.from("airports").select("code,lat,lon,elevation_ft").in("code", codes)).data;
  if (!aps) aps = (await db.from("airports").select("code,lat,lon").in("code", codes)).data;
  const airports = new Map((aps ?? []).map((a) => [a.code, { lat: a.lat, lon: a.lon, elevFt: a.elevation_ft ?? null }]));
  const { data: stored } = await db.from("live_positions").select("*").in("flight_id", all.map((f) => f.id));
  const known = new Map((stored ?? []).map((r) => [r.flight_id as string, r]));

  // your own flights are followed one at a time: only the one you are on right now, and it goes first
  const mine = all.filter((f) => f.user_id === userId).flatMap((f) => {
    const from = airports.get(f.from_airport), to = airports.get(f.to_airport), r = known.get(f.id);
    if (!from || !to) return [];
    const t = flightWindow(f, from, to);
    const state = { stage: (r?.stage ?? "waiting") as "waiting" | "airborne" | "landed", seenAt: r?.seen_at ? Date.parse(r.seen_at) : null };
    return inWindow(now, t, state) ? [{ f, t, state }] : [];
  });
  const current = pickCurrent(mine, now)?.f;
  const flights = [...(current ? [current] : []), ...all.filter((f) => f.user_id !== userId)];

  const notes: Note[] = [];
  let checked = 0, failed = 0; // failed = adsb.fi didn't answer properly
  for (const f of flights) {
    if (checked >= MAX_FLIGHTS) break;
    const label = f.flight_number ?? `${f.from_airport}-${f.to_airport}`;
    const from = airports.get(f.from_airport), to = airports.get(f.to_airport);
    if (!from || !to) continue;

    // inside its window (30 min before scheduled departure to 2 hours after scheduled arrival)? A flight with no
    // departure time counts as possible all day.
    const t = flightWindow(f, from, to);
    const r = known.get(f.id);
    const seenAt = r?.seen_at ? Date.parse(r.seen_at) : null;
    if (!inWindow(now, t, { stage: r?.stage ?? "waiting", seenAt })) { notes.push({ flight: label, result: "outside its tracking window" }); continue; }
    if (r?.polled_at && now - Date.parse(r.polled_at) < RECENT_MS) { notes.push({ flight: label, result: "checked a moment ago" }); continue; }

    const callsigns = callsignCandidates(f.flight_number);
    const hex = r?.hex as string | undefined;
    const reg = f.registration?.toUpperCase();
    // what to ask adsb.fi, in order, until something answers: the aircraft's hex code, then its registration,
    // then every callsign the flight might fly under (the airline's own and its regional partners)
    const attempts: { url: string; match: (s: Sighting) => boolean }[] = [];
    if (hex) attempts.push({ url: `${ADSB}/hex/${hex}`, match: (s) => s.hex === hex });
    else {
      if (reg) attempts.push({ url: `${ADSB}/registration/${encodeURIComponent(reg)}`, match: (s) => s.reg === reg });
      if (callsigns.length) attempts.push({ url: `${ADSB}/callsign/${callsigns.map(encodeURIComponent).join(",")}`, match: (s) => callsigns.includes(s.callsign) });
    }
    if (attempts.length === 0) { notes.push({ flight: label, result: "no registration and unknown airline code: can't find the aircraft" }); continue; }

    checked++;
    let sightings: Sighting[] = [];
    let answered = false;
    for (const at of attempts) {
      await new Promise((res) => setTimeout(res, 1100)); // adsb.fi allows about one request a second
      try {
        const res = await fetch(at.url, { headers: { "User-Agent": "Wingmates-live-tracker" }, signal: AbortSignal.timeout(8000) });
        if (!res.ok) continue;
        answered = true;
        sightings = parseSightings(await res.json()).filter(at.match);
        if (sightings.length) break;
      } catch { /* try the next way of finding it */ }
    }
    if (!answered) { failed++; notes.push({ flight: label, result: "adsb.fi didn't answer" }); continue; }

    const before: State = r
      ? { stage: r.stage, hex: r.hex, lat: r.lat, lon: r.lon, altFt: r.alt_ft, speedKt: r.speed_kt, trackDeg: r.track_deg, onGround: r.on_ground, takeoffAt: r.takeoff_at ? Date.parse(r.takeoff_at) : null, seenAt: r.seen_at ? Date.parse(r.seen_at) : null }
      : { stage: "waiting" };
    const hit = pickSighting(sightings, from, to, before, callsigns);
    const after = step(before, hit, from, to, Date.now());
    await db.from("live_positions").upsert({
      flight_id: f.id, user_id: f.user_id, stage: after.stage, hex: after.hex ?? null, lat: after.lat ?? null, lon: after.lon ?? null,
      alt_ft: after.altFt ?? null, speed_kt: after.speedKt ?? null, track_deg: after.trackDeg ?? null, on_ground: !!after.onGround,
      takeoff_at: after.takeoffAt ? new Date(after.takeoffAt).toISOString() : null, seen_at: after.seenAt ? new Date(after.seenAt).toISOString() : null,
      polled_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    });
    notes.push({
      flight: label,
      result: !sightings.length ? "adsb.fi has no aircraft under that identifier right now"
        : !hit ? "found an aircraft, but it didn't match this flight (stale, or not on its route)"
        : after.stage === "airborne" ? "in the air: position saved"
        : after.stage === "landed" ? "landed"
        : "found on the ground, not flying yet",
    });
  }
  // "down" only when every request we made failed; "unknown" when we didn't need to ask anything
  const provider = checked === 0 ? "unknown" : failed === checked ? "down" : "ok";
  return NextResponse.json({ checked, provider, notes });
}
