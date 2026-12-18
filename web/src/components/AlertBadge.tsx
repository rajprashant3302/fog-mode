import type { AlertState } from "@fogmode/contracts";

const LABELS: Record<AlertState, string> = {
  ON_TRACK: "On track",
  WATCH: "Watching",
  AT_RISK: "At risk",
  LIKELY_MISSED: "Likely missed",
  MADE: "Connection made",
  MISSED: "Connection missed",
};

const COLOURS: Record<AlertState, string> = {
  ON_TRACK: "bg-ok-soft text-ok",
  MADE: "bg-ok-soft text-ok",
  WATCH: "bg-watch-soft text-watch",
  AT_RISK: "bg-risk-soft text-risk",
  LIKELY_MISSED: "bg-missed-soft text-missed",
  MISSED: "bg-missed-soft text-missed",
};

const BADGE = "inline-block rounded-full px-2.5 py-1 text-sm font-semibold";

/** The trip's alert state as a coloured label. Colour is never the only signal: the text says it. */
export function AlertBadge({ state }: { state: AlertState | null }) {
  if (!state) return <span className={`${BADGE} bg-line`}>Checking…</span>;
  return <span className={`${BADGE} ${COLOURS[state]}`}>{LABELS[state]}</span>;
}
