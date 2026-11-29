"use client";

import { useRouter } from "next/navigation";
import { AIRPORTS, type Flight } from "@/lib/core";
import { arrOf, depOf, FINISHED_AFTER_HOURS, toLeg } from "@/lib/itinerary";
import { livePhase } from "@/lib/liveDisplay";
import { useLivePositions } from "@/lib/livePositions";
import { useNow } from "./useNow";

const LEAD_MS = 30 * 60_000; // the tracker starts looking this long before the scheduled departure

/**
 * At the top of the edit card for one of your flights that is happening now:
 *  - the plane has a fresh live position -> a button that opens the map on this flight;
 *  - it is around its flight time but nothing can be seen -> a plain message in the button's place (we can't tell if it
 *    hasn't left, is out of range, or has landed);
 *  - any other time -> nothing.
 */
export function FlightLiveStatus({ flight, onClose }: { flight: Flight; onClose: () => void }) {
  const router = useRouter();
  const now = useNow(15_000) ?? new Date();
  const leg = toLeg(flight);
  // flights with no departure time can't be placed on the clock: they only get the button, when a position exists
  const inWindow = !!leg.dep && now.getTime() >= depOf(leg).getTime() - LEAD_MS && now.getTime() <= arrOf(leg).getTime() + FINISHED_AFTER_HOURS * 3_600_000;
  const { positions } = useLivePositions(inWindow || !leg.dep); // also tells the tracker to follow this flight
  const pos = positions[flight.id];
  const live = !!pos && !!AIRPORTS[flight.from] && !!AIRPORTS[flight.to] && !!livePhase(pos, AIRPORTS[flight.from].lngLat, AIRPORTS[flight.to].lngLat, now.getTime());

  if (live) {
    return (
      <button type="button" className="btn primary live-go" onClick={() => { router.push(`/map?flight=${flight.id}`); onClose(); }}>
        <span className="dot pulse" aria-hidden="true" /> See this flight live on the map
      </button>
    );
  }
  if (!inWindow) return null;
  return <p className="form-hint" role="status">No live position for this flight right now. It may not have left yet, may be out of range, or may have landed. A button to open the map appears here as soon as it’s found.</p>;
}
