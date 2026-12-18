/**
 * A seeded random number generator. The same trip at the same moment always gets the same
 * samples, so a replayed night gives exactly the same verdicts and tests are repeatable.
 */
import { createHash } from "node:crypto";

/** Uniform in [0, 1). */
export type Random = () => number;

/** mulberry32, seeded from sha256(tripId|now). Fast, and plenty for Monte Carlo. */
export function seededRandom(tripId: string, nowIso: string): Random {
  let state = createHash("sha256").update(`${tripId}|${nowIso}`).digest().readUInt32BE(0);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
