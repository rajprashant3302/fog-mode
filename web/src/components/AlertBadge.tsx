import type { AlertState } from "@fogmode/contracts";

const LABELS: Record<AlertState, string> = {
  ON_TRACK: "On track",
  WATCH: "Watching",
  AT_RISK: "At risk",
  LIKELY_MISSED: "Likely missed",
  MADE: "Connection made",
  MISSED: "Connection missed",
};

/** The trip's alert state as a coloured label. Colour is never the only signal: the text says it. */
export function AlertBadge({ state }: { state: AlertState | null }) {
  if (!state) return <span className="badge">Checking…</span>;
  return (
    <span className={`badge badge--${state.toLowerCase().replace("_", "-")}`}>{LABELS[state]}</span>
  );
}
