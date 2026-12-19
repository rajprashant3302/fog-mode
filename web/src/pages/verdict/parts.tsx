/** The verdict page's pieces: one change of trains, one train, the live status, the route. */
import type { Alternative, ConnectionVerdict } from "@fogmode/contracts";
import gsap from "gsap";
import {
  ArrowRight,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Clock,
  Footprints,
  RefreshCw,
  TrainFront,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertBadge } from "@/components/AlertBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useNow } from "@/lib/use-live-trip";
import { cn } from "@/lib/utils";
import type { JourneyRow } from "./verdict-view";
import {
  expectedDelayMinutes,
  formatIstTime,
  isInsufficient,
  minutesBetween,
  percent,
  spareMinutes,
} from "./verdict-view";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A number that counts to its new value when the verdict changes. GSAP writes the digits straight
 * into the DOM, so React never re-renders them mid-count; screen readers get the plain value.
 */
export function AnimatedNumber({ value, className }: { value: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const displayed = useRef<number | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const from = displayed.current;
    if (from === null || from === value || reducedMotion()) {
      displayed.current = value;
      element.textContent = String(value);
      return;
    }
    const counter = { value: from };
    const tween = gsap.to(counter, {
      value,
      duration: 0.9,
      ease: "power2.out",
      onUpdate: () => {
        displayed.current = Math.round(counter.value);
        element.textContent = String(displayed.current);
      },
    });
    return () => {
      tween.kill();
    };
  }, [value]);

  return (
    <span className={className}>
      <span ref={ref} aria-hidden="true" />
      <span className="sr-only">{value}</span>
    </span>
  );
}

function agoLabel(from: Date, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - from.getTime()) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} min ago`;
}

/**
 * Only this line ticks each second, not the whole page. Screen readers hear the state ("Live",
 * "Can't reach…") when it changes, never the seconds counting up.
 */
export function LiveStatus({
  lastFetchedAt,
  refreshing,
  failing,
  paused,
  onRefresh,
}: {
  lastFetchedAt: Date | null;
  refreshing: boolean;
  failing: boolean;
  paused: boolean;
  onRefresh: () => void;
}) {
  const now = useNow();
  const status = paused
    ? "Paused while you look back"
    : failing
      ? "Can't reach Fog Mode, retrying"
      : lastFetchedAt
        ? "Live"
        : "Connecting…";
  const checked = !paused && !failing && lastFetchedAt ? agoLabel(lastFetchedAt, now) : null;
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <span className="relative flex size-2.5" aria-hidden="true">
        {!paused && !failing && (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-60" />
        )}
        <span
          className={cn(
            "relative inline-flex size-2.5 rounded-full",
            paused ? "bg-muted-foreground" : failing ? "bg-missed" : "bg-ok",
          )}
        />
      </span>
      <span>
        <span aria-live="polite">{status}</span>
        {checked && <span> · checked {checked}</span>}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={onRefresh}
        disabled={refreshing}
        aria-label="Check now"
        className="text-muted-foreground hover:text-foreground"
      >
        <RefreshCw className={cn(refreshing && "animate-spin")} />
      </Button>
    </div>
  );
}

/** ORG → CHG → MID → HOME, changes picked out. Wraps on narrow screens. */
export function RouteLine({ stations }: { stations: string[] }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-1.5" aria-label="Your route">
      {stations.map((station, index) => {
        const isChange = index > 0 && index < stations.length - 1;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a stop's place in the route is its identity; codes can repeat while typing.
          <li key={index} className="flex items-center gap-2">
            {index > 0 && (
              <ArrowRight aria-hidden="true" className="size-4 text-muted-foreground" />
            )}
            <span
              className={cn(
                "font-mono text-base font-semibold tracking-wide sm:text-lg",
                isChange ? "text-primary" : "text-foreground",
              )}
            >
              {station}
            </span>
            {isChange && <span className="sr-only">(change)</span>}
          </li>
        );
      })}
    </ol>
  );
}

const STATE_TONE = {
  ON_TRACK: { band: "bg-ok/25", mark: "bg-ok", ring: "ring-ok/40" },
  MADE: { band: "bg-ok/25", mark: "bg-ok", ring: "ring-ok/40" },
  WATCH: { band: "bg-watch/25", mark: "bg-watch", ring: "ring-watch/40" },
  AT_RISK: { band: "bg-risk/25", mark: "bg-risk", ring: "ring-risk/50" },
  LIKELY_MISSED: { band: "bg-missed/25", mark: "bg-missed", ring: "ring-missed/50" },
  MISSED: { band: "bg-missed/25", mark: "bg-missed", ring: "ring-missed/50" },
} as const;

/**
 * The change on one line of time: when the train may arrive (the band, 10th to 90th
 * percentile), when it most likely does (the dot), the walk to the other platform, and when the
 * onward train leaves (the bright line). The walk crossing the line is a miss.
 */
export function BufferBar({ connection }: { connection: ConnectionVerdict }) {
  const { arrivalRange, scheduledDeparture, transferMinutes } = connection;
  if (!scheduledDeparture) return null;
  const readyMs = Date.parse(arrivalRange.p50) + transferMinutes.p50 * 60_000;
  const start =
    Math.min(Date.parse(arrivalRange.p10), Date.parse(scheduledDeparture)) - 10 * 60_000;
  const end =
    Math.max(Date.parse(arrivalRange.p90), Date.parse(scheduledDeparture), readyMs) + 10 * 60_000;
  const at = (ms: number) => `${(((ms - start) / (end - start)) * 100).toFixed(2)}%`;
  const width = (from: number, to: number) =>
    `${((Math.max(0, to - from) / (end - start)) * 100).toFixed(2)}%`;
  const tone = STATE_TONE[connection.state];
  const p50 = Date.parse(arrivalRange.p50);
  const departs = Date.parse(scheduledDeparture);

  return (
    <figure className="space-y-1.5">
      <div className="relative h-9 overflow-hidden rounded-md bg-secondary/70" aria-hidden="true">
        <div
          className={cn("absolute inset-y-2 rounded-sm", tone.band)}
          style={{
            left: at(Date.parse(arrivalRange.p10)),
            width: width(Date.parse(arrivalRange.p10), Date.parse(arrivalRange.p90)),
          }}
        />
        <div
          className="absolute top-1/2 h-1 -translate-y-1/2 bg-[repeating-linear-gradient(90deg,var(--muted-foreground)_0_4px,transparent_4px_7px)]"
          style={{ left: at(p50), width: width(p50, readyMs) }}
        />
        <div
          className={cn(
            "absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-4 ring-background",
            tone.mark,
          )}
          style={{ left: at(p50) }}
        />
        <div
          className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground shadow-[0_0_12px_var(--foreground)]"
          style={{ left: at(departs) }}
        />
      </div>
      <figcaption className="flex justify-between gap-2 font-mono text-[0.6875rem] text-muted-foreground">
        <span>
          arrive {formatIstTime(arrivalRange.p10)}–{formatIstTime(arrivalRange.p90)}
        </span>
        <span className="text-foreground">departs {formatIstTime(scheduledDeparture)}</span>
      </figcaption>
    </figure>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[0.6875rem] font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </dt>
      <dd className={cn("mt-0.5 font-mono text-base font-semibold tabular-nums", tone)}>{value}</dd>
    </div>
  );
}

function BackupTrain({
  alternative,
  isLastChange,
}: {
  alternative: Alternative;
  isLastChange: boolean;
}) {
  const pct = percent(alternative.makeProbability);
  const safe = alternative.makeProbability >= 0.8;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border bg-background/60 px-3 py-2.5">
      <div className="min-w-0">
        <p className="font-mono font-semibold">
          {alternative.trainNumber}
          <span className="ml-2 font-sans text-sm font-normal text-muted-foreground">
            leaves {formatIstTime(alternative.departure)}
            {alternative.expectedArrival && (
              <> · arrives {formatIstTime(alternative.expectedArrival)}</>
            )}
          </span>
        </p>
        {!isLastChange && alternative.keepsNextConnection !== null && (
          <p
            className={cn(
              "mt-0.5 text-xs",
              alternative.keepsNextConnection ? "text-ok" : "text-missed",
            )}
          >
            {alternative.keepsNextConnection
              ? "Still in time for your next train"
              : "Too late for your next train"}
          </p>
        )}
      </div>
      <Badge
        variant="outline"
        className={cn(
          "rounded-full font-mono",
          safe ? "border-ok/40 bg-ok-soft text-ok" : "border-risk/40 bg-risk-soft text-risk",
        )}
      >
        {pct}% to catch
      </Badge>
    </li>
  );
}

export function ConnectionCard({
  connection,
  station,
  index,
  count,
  departingTrain,
  focused,
  offPlan,
}: {
  connection: ConnectionVerdict | undefined;
  /** The change station, known from the legs before any verdict exists. */
  station: string;
  index: number;
  count: number;
  departingTrain: string;
  focused: boolean;
  offPlan: boolean;
}) {
  const risky =
    connection?.state === "AT_RISK" ||
    connection?.state === "LIKELY_MISSED" ||
    connection?.state === "MISSED";
  const [open, setOpen] = useState(risky);
  // Open the backups by itself when this change turns risky; never close them on the reader.
  useEffect(() => {
    if (risky) setOpen(true);
  }, [risky]);

  const title = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <p className="text-[0.6875rem] font-semibold tracking-[0.18em] text-muted-foreground uppercase">
          Change {index + 1} of {count}
        </p>
        <h3 className="font-display text-2xl leading-tight font-bold tracking-wide uppercase">
          {station}
        </h3>
      </div>
      {offPlan ? (
        <Badge variant="outline" className="rounded-full text-muted-foreground">
          Off plan
        </Badge>
      ) : (
        <AlertBadge state={connection?.state ?? null} />
      )}
    </div>
  );

  if (!connection) {
    return (
      <Card className="gap-3 p-4 sm:p-5">
        {title}
        <p className="text-sm text-muted-foreground">Working out this change…</p>
      </Card>
    );
  }

  const delay = expectedDelayMinutes(connection);
  const spare = spareMinutes(connection);
  const decided = connection.state === "MADE" || connection.state === "MISSED";
  const waiting = isInsufficient(connection);

  return (
    <Card
      className={cn(
        "gap-4 p-4 transition-shadow sm:p-5",
        focused && !decided && "ring-2 ring-offset-2 ring-offset-background",
        focused && !decided && STATE_TONE[connection.state].ring,
        offPlan && "opacity-55",
      )}
      aria-current={focused ? "step" : undefined}
    >
      {title}

      {offPlan ? (
        <p className="text-sm text-muted-foreground">
          You missed an earlier change, so this one no longer applies.
        </p>
      ) : waiting ? (
        <p className="flex items-start gap-2 rounded-lg bg-watch-soft px-3 py-2 text-sm text-watch">
          <Clock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {connection.reason}
        </p>
      ) : (
        <>
          {!decided && <BufferBar connection={connection} />}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <Stat
              label="Arrive"
              value={
                delay !== null && delay > 0
                  ? `${formatIstTime(connection.arrivalRange.p50)} · ${delay}m late`
                  : formatIstTime(connection.arrivalRange.p50)
              }
              tone={delay !== null && delay > 15 ? "text-risk" : undefined}
            />
            <Stat
              label={`${departingTrain} leaves`}
              value={
                connection.scheduledDeparture ? formatIstTime(connection.scheduledDeparture) : "—"
              }
            />
            <Stat label="To change" value={`~${Math.round(connection.transferMinutes.p50)} min`} />
            {decided ? (
              <Stat
                label="Result"
                value={connection.state === "MADE" ? "Made it" : "Missed"}
                tone={connection.state === "MADE" ? "text-ok" : "text-missed"}
              />
            ) : (
              <Stat
                label="Spare"
                value={spare === null ? "—" : spare >= 0 ? `${spare} min` : `${-spare} min short`}
                tone={
                  spare !== null && spare < 0
                    ? "text-missed"
                    : spare !== null && spare < 10
                      ? "text-risk"
                      : "text-ok"
                }
              />
            )}
          </dl>
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            {decided && connection.state === "MADE" ? (
              <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ok" />
            ) : (
              <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            )}
            <span>
              {connection.reason}{" "}
              <span className="text-xs whitespace-nowrap">({connection.sourceLine})</span>
            </span>
          </p>
        </>
      )}

      {!offPlan && connection.state !== "MADE" && (
        <Collapsible open={open} onOpenChange={setOpen} className="border-t pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="-ml-2 gap-1.5">
                <ChevronDown
                  aria-hidden="true"
                  className={cn("transition-transform", open && "rotate-180")}
                />
                Backup trains ({connection.alternatives.length})
              </Button>
            </CollapsibleTrigger>
            {connection.decideBy && (
              <Badge
                variant="outline"
                className="rounded-full border-risk/40 bg-risk-soft text-risk"
              >
                Decide by {formatIstTime(connection.decideBy)}
              </Badge>
            )}
            {!decided && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {percent(connection.missProbability)}% risk of missing
              </span>
            )}
          </div>
          <CollapsibleContent className="pt-3">
            {connection.alternatives.length > 0 ? (
              <ul className="space-y-2">
                {connection.alternatives.map((alternative) => (
                  <BackupTrain
                    key={`${alternative.trainNumber}-${alternative.departure}`}
                    alternative={alternative}
                    isLastChange={index === count - 1}
                  />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No later train from {connection.station} fits the safety margin yet.
              </p>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              Timetable times; their live delay is unknown until you board.
            </p>
          </CollapsibleContent>
        </Collapsible>
      )}
    </Card>
  );
}

/** One train of the journey, between its changes. */
export function LegRow({ row, last }: { row: JourneyRow; last: boolean }) {
  const { leg } = row;
  const minutes = row.departs && row.arrives ? minutesBetween(row.departs, row.arrives) : null;
  return (
    <div className="flex items-center gap-3 px-1 py-1 sm:gap-4">
      <span
        className="grid size-9 shrink-0 place-items-center rounded-full border bg-card text-primary"
        aria-hidden="true"
      >
        <TrainFront className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm">
          <span className="font-semibold">Train {row.number}</span>
          <span className="ml-2 font-mono text-muted-foreground">{leg.trainNumber}</span>
          {leg.coach && (
            <span className="ml-2 text-xs text-muted-foreground">coach {leg.coach}</span>
          )}
        </p>
        <p className="font-mono text-xs text-muted-foreground">
          {leg.fromStation} → {leg.toStation}
          {row.departs && <> · leaves {formatIstTime(row.departs)}</>}
          {row.arrives && <> · due {formatIstTime(row.arrives)}</>}
          {minutes !== null && minutes > 0 && (
            <>
              {" "}
              · {Math.floor(minutes / 60)}h {String(minutes % 60).padStart(2, "0")}m
            </>
          )}
        </p>
      </div>
      {last && (
        <span className="hidden items-center gap-1 text-xs text-muted-foreground sm:flex">
          <Footprints aria-hidden="true" className="size-3.5" /> destination
        </span>
      )}
    </div>
  );
}
