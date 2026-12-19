/**
 * Keep a trip fresh on screen without a page refresh.
 *
 * The engine re-evaluates a trip whenever its trains report (about once a minute near a change),
 * so the page polls GET /trips/{id}:
 *   - every LIVE_POLL_MS while the tab is visible, and once more the moment it becomes visible,
 *     regains focus or comes back online, so a phone pulled from a pocket is current at once;
 *   - not at all while the tab is hidden, to spare the battery and the API;
 *   - backing off up to MAX_BACKOFF_MS while requests fail, so a dead network isn't hammered;
 *   - every DECIDED_POLL_MS once the journey is decided (made or missed): nothing will change.
 * A response that carries the same verdict as the last one doesn't re-render. Every verdict seen
 * is kept, so the page can show how the night unfolded.
 */
import type { AlertState, Trip, Verdict } from "@fogmode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiRequestError, api } from "./api";

export const LIVE_POLL_MS = 15_000;
export const DECIDED_POLL_MS = 120_000;
export const MAX_BACKOFF_MS = 60_000;

export interface VerdictSnapshot {
  verdict: Verdict;
  alertState: AlertState | null;
}

export interface LiveTrip {
  trip: Trip | null;
  /** The last request's error, cleared by the next success. */
  error: ApiRequestError | null;
  /** True until the first response, success or failure. */
  loading: boolean;
  refreshing: boolean;
  /** When the page last heard from the API. */
  lastFetchedAt: Date | null;
  /** Every distinct verdict seen since the page opened, oldest first. */
  history: VerdictSnapshot[];
  refresh: () => Promise<void>;
}

const MAX_HISTORY = 120;

/** Same verdict, state and push count: nothing on screen would change. */
function sameTrip(a: Trip | null, b: Trip): boolean {
  return (
    a !== null &&
    a.tripId === b.tripId &&
    a.alertState === b.alertState &&
    a.pushCount === b.pushCount &&
    a.verdict?.updatedAt === b.verdict?.updatedAt
  );
}

/**
 * A trip saved before journeys had several connections carries a verdict without them. The page
 * reads `connections[focus]` everywhere, so such a verdict shows as "not evaluated yet" until the
 * engine writes a new one.
 */
function withCurrentVerdict(trip: Trip): Trip {
  return trip.verdict && !Array.isArray(trip.verdict.connections)
    ? { ...trip, verdict: null }
    : trip;
}

const isDecided = (trip: Trip | null) =>
  trip?.alertState === "MADE" || trip?.alertState === "MISSED";

export function useLiveTrip(tripId: string): LiveTrip {
  const [trip, setTrip] = useState<Trip | null>(null);
  const [error, setError] = useState<ApiRequestError | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastFetchedAt, setLastFetchedAt] = useState<Date | null>(null);
  const [history, setHistory] = useState<VerdictSnapshot[]>([]);

  const tripRef = useRef<Trip | null>(null);
  const failures = useRef(0);
  /** The trip was deleted or expired: stop asking for it. */
  const gone = useRef(false);
  const inFlight = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    if (!tripId) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setRefreshing(true);
    try {
      const next = withCurrentVerdict(await api.getTrip(tripId, controller.signal));
      if (controller.signal.aborted) return;
      failures.current = 0;
      setError(null);
      setLastFetchedAt(new Date());
      if (!sameTrip(tripRef.current, next)) {
        tripRef.current = next;
        setTrip(next);
        const verdict = next.verdict;
        if (verdict) {
          setHistory((previous) =>
            previous.some((snap) => snap.verdict.updatedAt === verdict.updatedAt)
              ? previous
              : [...previous, { verdict, alertState: next.alertState }].slice(-MAX_HISTORY),
          );
        }
      }
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (caught instanceof ApiRequestError && caught.status === 404) {
        // Deleted from another device, or expired: show "can't find this trip", not an outage.
        gone.current = true;
        tripRef.current = null;
        setTrip(null);
      }
      failures.current += 1;
      setError(
        caught instanceof ApiRequestError
          ? caught
          : new ApiRequestError(0, "UNKNOWN", "Something went wrong"),
      );
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setRefreshing(false);
        setLoading(false);
      }
    }
  }, [tripId]);

  useEffect(() => {
    // A new trip id starts from nothing.
    tripRef.current = null;
    failures.current = 0;
    gone.current = false;
    setTrip(null);
    setHistory([]);
    setError(null);
    setLoading(true);

    let cancelled = false;
    const clear = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    const delay = () => {
      if (failures.current > 0) {
        return Math.min(MAX_BACKOFF_MS, LIVE_POLL_MS * 2 ** (failures.current - 1));
      }
      return isDecided(tripRef.current) ? DECIDED_POLL_MS : LIVE_POLL_MS;
    };
    const schedule = () => {
      clear();
      if (cancelled || gone.current || document.visibilityState === "hidden") return;
      timer.current = setTimeout(async () => {
        await load();
        schedule();
      }, delay());
    };
    const now = async () => {
      if (cancelled || gone.current || document.visibilityState === "hidden") return;
      clear();
      await load();
      schedule();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") clear();
      else void now();
    };

    void now();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", now);
    window.addEventListener("online", now);
    return () => {
      cancelled = true;
      clear();
      inFlight.current?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", now);
      window.removeEventListener("online", now);
    };
  }, [load]);

  return { trip, error, loading, refreshing, lastFetchedAt, history, refresh: load };
}

/** The current time, ticking every `intervalMs`, for "updated 20 s ago" labels. */
export function useNow(intervalMs = 1_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
