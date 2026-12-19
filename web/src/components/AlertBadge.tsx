import type { AlertState } from "@fogmode/contracts";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const LABELS: Record<AlertState, string> = {
  ON_TRACK: "On track",
  WATCH: "Watching",
  AT_RISK: "At risk",
  LIKELY_MISSED: "Likely missed",
  MADE: "Connection made",
  MISSED: "Connection missed",
};

const COLOURS: Record<AlertState, string> = {
  ON_TRACK: "border-ok/40 bg-ok-soft text-ok",
  MADE: "border-ok/40 bg-ok-soft text-ok",
  WATCH: "border-watch/40 bg-watch-soft text-watch",
  AT_RISK: "border-risk/40 bg-risk-soft text-risk",
  LIKELY_MISSED: "border-missed/40 bg-missed-soft text-missed",
  MISSED: "border-missed/40 bg-missed-soft text-missed",
};

const BADGE = "gap-2 rounded-full px-3 py-1 text-sm font-semibold";

/** The trip's alert state as a coloured label. Colour is never the only signal: the text says it. */
export function AlertBadge({ state }: { state: AlertState | null }) {
  if (!state) {
    return (
      <Badge
        variant="outline"
        className={cn(BADGE, "border-border bg-secondary text-muted-foreground")}
      >
        <span
          aria-hidden="true"
          className="size-2 animate-pulse rounded-full bg-muted-foreground"
        />
        Checking…
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className={cn(BADGE, COLOURS[state])}>
      <span
        aria-hidden="true"
        className="size-2 rounded-full bg-current shadow-[0_0_10px_currentColor]"
      />
      {LABELS[state]}
    </Badge>
  );
}
