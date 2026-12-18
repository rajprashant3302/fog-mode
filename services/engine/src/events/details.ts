/** Builders for the events the engine emits. The shapes come from @fogmode/contracts. */
import {
  type AlertState,
  type Alternative,
  type ConnectionRiskChanged,
  DETAIL_TYPE,
  SCHEMA_VERSION,
} from "@fogmode/contracts";
import { toIstIso } from "../lib/clock";

export { DETAIL_TYPE };

export interface RiskChange {
  tripId: string;
  now: Date;
  previousState: AlertState | null;
  state: AlertState;
  previousRecommendedTrain?: string | null;
  recommendedTrain?: string | null;
  missProbability: number;
  reason: string;
  decideBy: Date | null;
  alternatives: Alternative[];
  push: boolean;
}

export function connectionRiskChanged(change: RiskChange): ConnectionRiskChanged {
  const recommendedTrain = change.recommendedTrain ?? change.alternatives[0]?.trainNumber ?? null;
  return {
    schemaVersion: SCHEMA_VERSION,
    tripId: change.tripId,
    now: toIstIso(change.now),
    previousState: change.previousState,
    state: change.state,
    previousRecommendedTrain: change.previousRecommendedTrain ?? null,
    recommendedTrain,
    missProbability: Math.round(change.missProbability * 10_000) / 10_000,
    reason: change.reason,
    decideBy: change.decideBy ? toIstIso(change.decideBy) : null,
    alternatives: change.alternatives,
    push: change.push,
  };
}
