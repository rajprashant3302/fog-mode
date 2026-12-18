/**
 * The shared fog factor: one draw per sample, applied to both legs.
 *
 * Without it the two legs look independent and the model is too optimistic on foggy nights:
 * a late first train and an on-time second train are less likely together than apart.
 */
import { notImplemented } from "../lib/not-implemented";
import type { Random } from "./random";

/** n multipliers around 1.0, with a heavier late tail on foggy nights. */
export function sampleFogFactors(_n: number, _random: Random, _foggyNight: boolean): number[] {
  return notImplemented("sampleFogFactors"); // TODO(prashant)
}
