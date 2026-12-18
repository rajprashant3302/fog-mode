/**
 * The shared fog factor: one draw per sample, applied to both legs.
 *
 * Without it the two legs look independent and the model is too optimistic on foggy nights:
 * a late first train and an on-time second train are less likely together than apart.
 */
import { toIstIso } from "../lib/clock";
import type { Random } from "./random";

// Assumptions for the shared North India winter fog factor.
export const CLEAR_NIGHT_MIN = 0.9;
export const CLEAR_NIGHT_SPAN = 0.25; // [0.90, 1.15]
export const FOGGY_NIGHT_BASE = 0.95;
export const FOGGY_NIGHT_TAIL_SPREAD = 0.75; // [0.95, 1.70]
export const FOGGY_NIGHT_TAIL_EXPONENT = 1.6;
export const FOG_MONTHS = new Set([11, 12, 1, 2]);
export const FOG_START_HOUR_IST = 20;
export const FOG_END_HOUR_IST = 10;

/**
 * Assumption: North India winter fog peaks on Dec-Feb (and late Nov) nights between 20:00 and 10:00 IST.
 */
export function isFoggyNight(now: Date): boolean {
  const ist = toIstIso(now);
  const month = Number(ist.slice(5, 7));
  const hour = Number(ist.slice(11, 13));
  return FOG_MONTHS.has(month) && (hour >= FOG_START_HOUR_IST || hour < FOG_END_HOUR_IST);
}

/** n multipliers around 1.0, with a heavier late tail on foggy nights. */
export function sampleFogFactors(n: number, random: Random, foggyNight: boolean): number[] {
  return Array.from({ length: n }, () => {
    const u = random();
    if (!foggyNight) return CLEAR_NIGHT_MIN + u * CLEAR_NIGHT_SPAN;
    return FOGGY_NIGHT_BASE + u ** FOGGY_NIGHT_TAIL_EXPONENT * FOGGY_NIGHT_TAIL_SPREAD;
  });
}
