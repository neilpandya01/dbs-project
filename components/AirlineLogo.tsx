"use client";

import { useState } from "react";
import type { Airline } from "@/lib/airlines";

/** An airline's logo, or its two-character code on a badge when there is no logo (or it fails to load). */
export function AirlineLogo({ airline, size = 28 }: { airline: Pick<Airline, "iata" | "logo">; size?: number }) {
  const [failed, setFailed] = useState(false);
  const width = Math.round(size * 1.6); // wide, so wordmark logos stay readable
  if (!airline.logo || failed) {
    return <span className="airline-logo badge-fallback" style={{ width, height: size, fontSize: Math.round(size * 0.42) }} aria-hidden="true">{airline.iata}</span>;
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="airline-logo" src={airline.logo} alt="" width={width} height={size} loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}
