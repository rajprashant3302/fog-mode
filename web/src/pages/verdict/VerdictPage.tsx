/**
 * The verdict: for every change of trains, will they make it, how sure are we, and what to do if
 * not. It stays live without a refresh (useLiveTrip polls GET /trips/{tripId}), counts numbers to
 * their new values, and says so when the news changes. Owner: Prashant.
 */
import type { Trip, Verdict } from "@fogmode/contracts";
import {
  BellOff,
  Eye,
  History,
  KeyRound,
  LocateFixed,
  Mail,
  PhoneCall,
  Send,
  TriangleAlert,
} from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { AlertBadge } from "@/components/AlertBadge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { ApiRequestError, api } from "@/lib/api";
import { ownerKeyFrom, privateTripPath, tripPath } from "@/lib/owner-key";
import { useLiveTrip, type VerdictSnapshot } from "@/lib/use-live-trip";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";
import { AnimatedNumber, ConnectionCard, LegRow, LiveStatus, RouteLine } from "./parts";
import {
  buildReplayPayload,
  formatIstTime,
  isInsufficient,
  isOffPlan,
  journeyRows,
  outageStartIso,
  percent,
  routeStations,
  stateCopy,
} from "./verdict-view";

const STATE_WORDS = {
  ON_TRACK: "on track",
  WATCH: "getting tight",
  AT_RISK: "at risk",
  LIKELY_MISSED: "likely missed",
  MADE: "made",
  MISSED: "missed",
} as const;

/** Tell the passenger, once, when the news changes while the page is open. */
function useChangeToasts(trip: Trip | null) {
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const verdict = trip?.verdict;
    if (!trip || !verdict || !trip.alertState) return;
    const focus = verdict.connections[verdict.focus];
    const key = `${trip.alertState}@${verdict.focus}`;
    if (seen.current !== null && seen.current !== key && focus) {
      const words = STATE_WORDS[trip.alertState];
      const message =
        trip.alertState === "MADE" ? "Every change made." : `Change at ${focus.station}: ${words}.`;
      const risky = trip.alertState === "AT_RISK" || trip.alertState === "LIKELY_MISSED";
      (risky || trip.alertState === "MISSED" ? toast.warning : toast.success)(message, {
        description: focus.reason,
      });
    }
    seen.current = key;
  }, [trip]);
}

function Summary({ trip, verdict }: { trip: Trip; verdict: Verdict | null }) {
  const changes = trip.legs.length - 1;
  if (!verdict || !trip.alertState) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">Working out your first estimate…</CardTitle>
          <CardDescription>
            We're watching all {trip.legs.length} trains. The first verdict usually appears within a
            minute.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Skeleton className="h-10 w-32" />
          <Skeleton className="h-2 w-full" />
        </CardContent>
      </Card>
    );
  }
  const focus = verdict.connections[verdict.focus];
  const copy = stateCopy(trip.alertState, focus?.station ?? "", changes);
  const makeAll = percent(1 - verdict.missProbability);
  const decided = trip.alertState === "MADE" || trip.alertState === "MISSED";
  // A change still waiting for its trains' data has no estimate yet; when every open change is
  // waiting, a big "100%" would be a guess dressed as a number.
  const open = verdict.connections.filter((c) => c.state !== "MADE" && c.state !== "MISSED");
  const waiting = open.filter(isInsufficient);
  const noEstimate = open.length > 0 && waiting.length === open.length;
  const tone =
    trip.alertState === "ON_TRACK" || trip.alertState === "MADE"
      ? "text-ok"
      : trip.alertState === "WATCH"
        ? "text-watch"
        : trip.alertState === "AT_RISK"
          ? "text-risk"
          : "text-missed";

  return (
    <Card className="gap-5 overflow-hidden">
      <CardHeader className="gap-2">
        <AlertBadge state={trip.alertState} />
        <CardTitle className="text-2xl leading-tight text-balance">{copy.headline}</CardTitle>
        <CardDescription className="text-base">{copy.guidance}</CardDescription>
      </CardHeader>
      {!decided && (
        <CardContent className="space-y-2">
          <p className="text-xs font-semibold tracking-[0.18em] text-muted-foreground uppercase">
            {changes > 1 ? "Chance of making every change" : "Chance of making it"}
          </p>
          {noEstimate ? (
            <p className="text-base text-muted-foreground">
              Waiting for live data from the trains. The chance appears once they report.
            </p>
          ) : (
            <>
              <p className={cn("font-display text-6xl leading-none font-bold tabular-nums", tone)}>
                <AnimatedNumber value={makeAll} />%
              </p>
              <Progress value={makeAll} aria-label="Chance of making every change" />
              {waiting.length > 0 && (
                <p className="text-sm text-muted-foreground">
                  Still waiting for data at {waiting.map((c) => c.station).join(", ")}.
                </p>
              )}
            </>
          )}
          {focus?.decideBy && (
            <p className="pt-1 text-sm">
              Decide by{" "}
              <span className="font-mono font-semibold text-risk">
                {formatIstTime(focus.decideBy)}
              </span>{" "}
              <span className="text-muted-foreground">at the latest, for {focus.station}.</span>
            </p>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function AlertsCard({ trip, ownerKey }: { trip: Trip; ownerKey: string | null }) {
  const { email, telegramChatId, callConsent } = trip.contact;
  // The API leaves the number out and says only whether calls are on.
  const calls = callConsent === true;
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-base">Where alerts go</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {email && (
          <div className="flex items-start gap-2">
            <Mail aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
            <p>
              <span className="font-medium">{email}</span>
              <span className="block text-muted-foreground">
                First time? Accept the AWS confirmation email, or alerts can't reach you.
              </span>
            </p>
          </div>
        )}
        {telegramChatId && (
          <div className="flex items-start gap-2">
            <Send aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
            <p>
              Telegram chat <span className="font-mono">{telegramChatId}</span>
              <span className="block text-muted-foreground">
                Open the Fog Mode bot and press Start if you haven't.
              </span>
            </p>
          </div>
        )}
        {calls && (
          <div className="flex items-start gap-2">
            <PhoneCall aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
            <p>
              Voice call to your phone
              <span className="block text-muted-foreground">
                Only when the connection turns risky. At most 2 calls per journey.
              </span>
            </p>
          </div>
        )}
        {!email && !telegramChatId && !calls && (
          <p className="text-muted-foreground">No alerts set. Keep this page open.</p>
        )}
        <p className="text-xs text-muted-foreground">At most {4} alerts per journey.</p>
        {ownerKey && <StopAlerts tripId={trip.tripId} ownerKey={ownerKey} />}
      </CardContent>
    </Card>
  );
}

/**
 * The owner's way out: deletes the trip, so the engine sends nothing more and stops polling
 * trains nobody else watches. Asks first, because every link to the trip stops working.
 */
function StopAlerts({ tripId, ownerKey }: { tripId: string; ownerKey: string }) {
  const navigate = useNavigate();
  const [stopping, setStopping] = useState(false);
  const [open, setOpen] = useState(false);
  const done = (message: string) => {
    toast.success(message, { description: "Check another journey whenever you like." });
    // Replace, so Back doesn't return to a trip that's gone, with its key in the address.
    navigate("/start", { replace: true });
  };
  const stop = async () => {
    setStopping(true);
    try {
      await api.deleteTrip(tripId, ownerKey);
      done("Alerts stopped. Fog Mode no longer watches this journey.");
    } catch (caught) {
      if (caught instanceof ApiRequestError && caught.status === 404) {
        done("This journey was already stopped.");
        return;
      }
      toast.error(
        caught instanceof ApiRequestError ? caught.message : "Couldn't stop the alerts. Try again.",
      );
      setStopping(false);
      setOpen(false);
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={(next) => !stopping && setOpen(next)}>
      <AlertDialogTrigger asChild>
        <Button
          variant="outline"
          className="w-full border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive"
        >
          <BellOff aria-hidden="true" />
          Stop alerts
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Stop alerts for this journey?</AlertDialogTitle>
          <AlertDialogDescription>
            Fog Mode stops watching these trains and sends no more alerts. This page and every link
            to it stop working, for you and for anyone you shared it with. This can't be undone, but
            you can check the journey again from the start.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={stopping}>Keep watching</AlertDialogCancel>
          <AlertDialogAction
            className={buttonVariants({ variant: "destructive" })}
            disabled={stopping}
            onClick={(event) => {
              // Stay open until the server answers.
              event.preventDefault();
              void stop();
            }}
          >
            <BellOff aria-hidden="true" />
            {stopping ? "Stopping…" : "Stop alerts"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Shown to whoever created the trip (their link carries the owner key): a view-only link to
 * share, and a reminder to keep their own, which is the only way to change the trip.
 */
function TripLinksCard({ tripId, ownerKey }: { tripId: string; ownerKey: string }) {
  const copy = async (path: string, what: string) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      toast.success(`${what} copied.`);
    } catch {
      toast.error("Couldn't copy. Copy it from the address bar instead.");
    }
  };
  return (
    <Card className="gap-3 border-primary/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound aria-hidden="true" className="size-4 text-primary" />
          This is your private link
        </CardTitle>
        <CardDescription>
          Only this page's link can change the trip. Bookmark it and keep it to yourself: we can't
          send it again. To show someone your journey, share the view-only link.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
        <Button onClick={() => void copy(tripPath(tripId), "View-only link")}>
          <Eye aria-hidden="true" />
          Copy view-only link
        </Button>
        <Button
          variant="secondary"
          onClick={() => void copy(privateTripPath(tripId, ownerKey), "Private link")}
        >
          <KeyRound aria-hidden="true" />
          Copy my private link
        </Button>
      </CardContent>
    </Card>
  );
}

function PhoneGpsCard({
  tripId,
  ownerKey,
  onSent,
}: {
  tripId: string;
  ownerKey: string | null;
  onSent: () => void;
}) {
  const [sending, setSending] = useState(false);
  const share = (key: string) => {
    if (!navigator.geolocation) {
      toast.error("This browser can't read your location.");
      return;
    }
    setSending(true);
    // The browser's timeout starts only once the permission prompt is answered; an ignored
    // prompt would leave the button spinning for good.
    let settled = false;
    const watchdog = window.setTimeout(() => {
      settled = true;
      setSending(false);
      toast.error("Couldn't read your location in time. Allow location access and try again.");
    }, 30_000);
    const settle = () => {
      if (settled) return false;
      settled = true;
      window.clearTimeout(watchdog);
      return true;
    };
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        if (!settle()) return;
        try {
          const accepted = await api.postLocation(tripId, key, {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracyMeters: position.coords.accuracy,
            observedAt: new Date(position.timestamp).toISOString(),
          });
          toast.success(
            accepted.lastStation
              ? `Placed your train near ${accepted.lastStation.code}.`
              : "Location received.",
            { description: "The verdict updates in a few seconds." },
          );
          onSent();
        } catch (caught) {
          toast.error(
            caught instanceof ApiRequestError ? caught.message : "Couldn't send your location.",
          );
        } finally {
          setSending(false);
        }
      },
      (geoError) => {
        if (!settle()) return;
        toast.error(`Couldn't read your location: ${geoError.message}`);
        setSending(false);
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-base">Train data stale?</CardTitle>
        <CardDescription>
          On board with no live updates? Your phone's position tells us where the train really is.
          We keep only the nearest station.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {ownerKey ? (
          <Button
            variant="secondary"
            onClick={() => share(ownerKey)}
            disabled={sending}
            className="w-full"
          >
            <LocateFixed aria-hidden="true" />
            {sending ? "Reading your location…" : "Share my location once"}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">
            Only the person who created this trip can send a location, from the private link they
            got then.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function NightHistory({
  history,
  selected,
  onSelect,
}: {
  history: VerdictSnapshot[];
  selected: number | null;
  onSelect: (index: number | null) => void;
}) {
  if (history.length < 2) return null;
  const last = history.length - 1;
  const index = selected ?? last;
  const snapshot = history[index];
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <History aria-hidden="true" className="size-4 text-primary" /> How tonight unfolded
        </CardTitle>
        <CardDescription>
          {history.length} updates since you opened this page. Slide back to see any of them.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Slider
          min={0}
          max={last}
          step={1}
          value={[index]}
          onValueChange={([next]) => onSelect(next === undefined || next === last ? null : next)}
          aria-label="Choose an update"
        />
        {snapshot && (
          <p className="flex justify-between text-xs text-muted-foreground">
            <span className="font-mono">{formatIstTime(snapshot.verdict.updatedAt)}</span>
            <span>{percent(1 - snapshot.verdict.missProbability)}% to make every change</span>
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function DemoTools({ trip, verdict }: { trip: Trip; verdict: Verdict | null }) {
  const [outage, setOutage] = useState(false);
  const payload = buildReplayPayload(trip, outage, outageStartIso(trip, verdict));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(payload);
      toast.success("Replay request copied.");
    } catch {
      toast.error("Couldn't copy. Select the text instead.");
    }
  };
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="text-muted-foreground">
          For the demo: replay this night
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 space-y-3 rounded-xl border bg-card p-4 text-sm">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="demo-outage">Simulate a 30-minute RailRadar outage</Label>
          <Switch id="demo-outage" checked={outage} onCheckedChange={setOutage} />
        </div>
        <pre className="max-h-48 overflow-auto rounded-lg bg-background p-3 font-mono text-xs">
          {payload}
        </pre>
        <Button size="sm" variant="secondary" onClick={copy}>
          Copy replay request
        </Button>
        <p className="text-xs text-muted-foreground">
          Replays use recorded RailRadar updates. Station change times and fog spreads that weren't
          measured use stated assumptions.
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}

function LoadingState() {
  return (
    <div className="mx-auto grid max-w-6xl gap-6 px-4 py-10 sm:px-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="space-y-4" role="status" aria-busy="true" aria-label="Loading your trip">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-10 w-80 max-w-full" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
      <Skeleton className="h-72 w-full" />
    </div>
  );
}

export function VerdictPage() {
  const { tripId = "" } = useParams();
  const ownerKey = ownerKeyFrom(useLocation().hash);
  const live = useLiveTrip(tripId);
  const [selected, setSelected] = useState<number | null>(null);
  // Wide screens keep the extras in the sticky side column; narrow ones put them after the trains.
  const wide = useMediaQuery("(min-width: 1024px)");
  useChangeToasts(live.trip);

  if (live.loading && !live.trip) return <LoadingState />;

  if (!live.trip) {
    const notFound = live.error?.status === 404;
    return (
      <div className="mx-auto max-w-xl px-4 py-16 sm:px-6">
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{notFound ? "We can't find this trip" : "Can't load this trip"}</AlertTitle>
          <AlertDescription>
            <p>
              {notFound
                ? "It may have finished more than a day ago, been stopped by the person who made it, or the link is incomplete."
                : (live.error?.message ?? "Something went wrong.")}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {!notFound && (
                <Button size="sm" onClick={() => void live.refresh()}>
                  Try again
                </Button>
              )}
              <Button size="sm" variant="outline" asChild>
                <Link to="/start">Check another journey</Link>
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const { trip } = live;
  const snapshot = selected !== null ? live.history[selected] : undefined;
  const verdict = snapshot?.verdict ?? trip.verdict;
  const viewTrip: Trip = snapshot ? { ...trip, verdict, alertState: snapshot.alertState } : trip;
  const rows = journeyRows(trip, verdict);
  const changes = trip.legs.length - 1;
  const extras = (
    <div className="space-y-4">
      <NightHistory history={live.history} selected={selected} onSelect={setSelected} />
      <AlertsCard trip={trip} ownerKey={ownerKey} />
      <PhoneGpsCard tripId={trip.tripId} ownerKey={ownerKey} onSent={() => void live.refresh()} />
    </div>
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-12">
      <header className="mb-6 space-y-3 lg:mb-8">
        <p className="text-xs font-semibold tracking-[0.2em] text-muted-foreground uppercase">
          Your journey · {trip.legs.length} trains · {changes}{" "}
          {changes === 1 ? "change" : "changes"}
        </p>
        <h1 className="sr-only">Your journey</h1>
        <RouteLine stations={routeStations(trip)} />
        <LiveStatus
          lastFetchedAt={live.lastFetchedAt}
          refreshing={live.refreshing}
          failing={live.error !== null}
          paused={snapshot !== undefined}
          onRefresh={() => void live.refresh()}
        />
      </header>

      {snapshot && (
        <Alert className="mb-6">
          <History aria-hidden="true" />
          <AlertTitle>Looking back at {formatIstTime(snapshot.verdict.updatedAt)}</AlertTitle>
          <AlertDescription>
            <Button
              size="sm"
              variant="link"
              className="h-auto p-0"
              onClick={() => setSelected(null)}
            >
              Back to live
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <aside className="space-y-4 lg:sticky lg:top-[calc(var(--header-h)+1.5rem)] lg:order-2">
          <Summary trip={viewTrip} verdict={verdict} />
          {ownerKey && <TripLinksCard tripId={trip.tripId} ownerKey={ownerKey} />}
          {wide && extras}
        </aside>

        <section aria-label="Every train and change" className="space-y-3 lg:order-1">
          {rows.map((row) => (
            <Fragment key={`${row.leg.runId}-${row.number}`}>
              <LegRow row={row} last={row.change === null} />
              {row.change && (
                <div className="border-l-2 border-dashed border-border pl-4 sm:ml-[1.0625rem] sm:pl-6">
                  <ConnectionCard
                    connection={row.change.verdict}
                    station={row.change.station}
                    index={row.change.index}
                    count={changes}
                    departingTrain={trip.legs[row.change.index + 1]?.trainNumber ?? "Next train"}
                    focused={verdict?.focus === row.change.index}
                    offPlan={verdict ? isOffPlan(verdict, row.change.index) : false}
                  />
                </div>
              )}
            </Fragment>
          ))}
        </section>

        {!wide && extras}
      </div>

      <div className="mt-8">
        <DemoTools trip={trip} verdict={verdict} />
      </div>
    </div>
  );
}
