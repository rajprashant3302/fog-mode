/**
 * Label each TrainRunUpdated with how much the engine can trust it (the `source` field).
 *
 *   live      Fresh RailRadar data.
 *   stale     The last observation is older than STALE_AFTER_MS, or the latest poll failed.
 *   phone     A location fix from the passenger's phone, snapped to the route.
 *   schedule  Nothing observed yet. The engine works from the timetable and history alone.
 *
 * The engine widens its estimate as data ages, so this label must be honest: never call old
 * data live because the last poll happened to succeed.
 */
import type { TrainRunUpdated } from "@fogmode/contracts";

export type Source = TrainRunUpdated["source"];

export const STALE_AFTER_MS = 10 * 60_000;

export interface SourceInput {
  /** RailRadar's lastUpdatedAt (or the phone fix time), not the time of the poll. */
  observedAt: Date | null;
  now: Date;
  pollFailed: boolean;
  fromPhone?: boolean;
}

export function classifySource({ observedAt, now, pollFailed, fromPhone }: SourceInput): Source {
  if (observedAt === null) return "schedule";
  if (now.getTime() - observedAt.getTime() > STALE_AFTER_MS) return "stale";
  if (fromPhone) return "phone";
  return pollFailed ? "stale" : "live";
}
