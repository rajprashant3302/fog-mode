/**
 * The verdict: will they make the connection, how sure are we, and what to do if not.
 * Reads everything from the trips API (GET /trips/{tripId} and POST /trips/{tripId}/location).
 * Owner: Prashant.
 */
import type { AlertState, Trip, Verdict } from "@fogmode/contracts";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { AlertBadge } from "../../components/AlertBadge";
import { ApiRequestError, api } from "../../lib/api";
import {
  buildReplayPayload,
  buildVerdictReasons,
  formatIstTime,
  isInsufficientData,
  PLAIN_STATE_COPY,
} from "./verdict-view";

const REFRESH_MS = 15_000;
const SAFE_ALTERNATIVE_PROBABILITY = 0.8;

interface VerdictSnapshot {
  verdict: Verdict;
  alertState: AlertState | null;
}

export function VerdictPage() {
  const { tripId = "" } = useParams();
  const [trip, setTrip] = useState<Trip | null>(null);
  const [snapshots, setSnapshots] = useState<VerdictSnapshot[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Phone GPS fix state
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const [sendingGps, setSendingGps] = useState(false);

  // Demo replay / outage switch helper state
  const [outageSwitch, setOutageSwitch] = useState(false);
  const [copiedPayload, setCopiedPayload] = useState(false);

  const loadTrip = useCallback(async () => {
    if (!tripId) {
      setError("Missing trip ID in the URL.");
      return;
    }
    setRefreshing(true);
    try {
      const next = await api.getTrip(tripId);
      setTrip(next);
      setError(null);
      if (next.verdict) {
        const nextVerdict = next.verdict;
        setSnapshots((prev) => {
          const exists = prev.some((snap) => snap.verdict.updatedAt === nextVerdict.updatedAt);
          if (exists) return prev;
          return [...prev, { verdict: nextVerdict, alertState: next.alertState }];
        });
      }
    } catch (caught) {
      setError(caught instanceof ApiRequestError ? caught.message : "Something went wrong");
    } finally {
      setRefreshing(false);
    }
  }, [tripId]);

  useEffect(() => {
    void loadTrip();
    const timer = setInterval(() => {
      void loadTrip();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [loadTrip]);

  const sendPhoneLocation = () => {
    if (!navigator.geolocation) {
      setGpsStatus("Location is unavailable in this browser.");
      return;
    }
    setSendingGps(true);
    setGpsStatus(null);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const accepted = await api.postLocation(tripId, {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracyMeters: pos.coords.accuracy,
            observedAt: new Date(pos.timestamp).toISOString(),
          });
          setGpsStatus(
            accepted.lastStation
              ? `Phone location placed near ${accepted.lastStation.code} (source: ${accepted.source}). Refreshing verdict…`
              : `Phone location accepted (source: ${accepted.source}). Refreshing verdict…`,
          );
          await loadTrip();
        } catch (caught) {
          setGpsStatus(
            caught instanceof ApiRequestError ? caught.message : "Could not send phone location.",
          );
        } finally {
          setSendingGps(false);
        }
      },
      (geoError) => {
        setGpsStatus(`Couldn't read phone GPS: ${geoError.message}`);
        setSendingGps(false);
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };

  // Initial loading state
  if (!trip && !error) {
    return (
      <section className="space-y-4" aria-busy="true">
        <div className="rounded-xl border border-line bg-surface p-5">
          <p className="text-base font-medium text-ink">Loading your trip from Fog Mode…</p>
          <p className="mt-1 text-sm text-muted">
            Fetching live status, uncertainty window, and backup services.
          </p>
        </div>
      </section>
    );
  }

  // Initial error state (no trip data at all)
  if (!trip && error) {
    return (
      <section className="space-y-4">
        <div
          className="rounded-xl border border-missed bg-missed-soft p-5 text-missed"
          role="alert"
        >
          <h1 className="text-lg font-bold">Unable to load this trip</h1>
          <p className="mt-1 text-sm">{error}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void loadTrip()}
              className="min-h-11 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white"
            >
              Try again
            </button>
            <Link
              to="/"
              className="min-h-11 rounded-lg border border-line bg-surface px-4 py-2 text-sm font-semibold text-ink"
            >
              Enter another trip
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (!trip) return null;

  const isScrubbing = selectedIdx !== null && snapshots[selectedIdx] !== undefined;
  const activeSnapshot = isScrubbing ? snapshots[selectedIdx] : undefined;
  const activeVerdict = activeSnapshot ? activeSnapshot.verdict : trip.verdict;
  const activeState = activeSnapshot ? activeSnapshot.alertState : trip.alertState;
  const insufficient = isInsufficientData(activeVerdict);
  const stateCopy = activeState ? PLAIN_STATE_COPY[activeState] : null;
  const makeChancePct = activeVerdict
    ? Math.max(0, Math.min(100, Math.round((1 - activeVerdict.missProbability) * 100)))
    : null;
  const isStaleOrEstimate =
    activeVerdict !== null &&
    (activeVerdict.sourceLine.startsWith("Stale") ||
      activeVerdict.sourceLine.startsWith("Estimate"));
  const replayPayload = buildReplayPayload(
    trip,
    outageSwitch,
    activeVerdict?.updatedAt ?? trip.createdAt,
  );

  return (
    <section className="space-y-4">
      {/* Header & route summary */}
      <div className="rounded-xl border border-line bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted">
              Change at {trip.changeStation}
            </p>
            <h1 className="mt-0.5 text-xl font-bold text-ink sm:text-2xl">
              {trip.legs[0].trainNumber} → {trip.legs[1].trainNumber}
            </h1>
            <p className="text-sm text-muted">
              {trip.legs[0].fromStation} → {trip.changeStation} → {trip.legs[1].toStation}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <AlertBadge state={activeState} />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-xs text-muted">
          <span>
            {isScrubbing
              ? `Viewing snapshot ${selectedIdx + 1} of ${snapshots.length} (${formatIstTime(activeVerdict?.updatedAt ?? trip.createdAt)} IST)`
              : "Auto-refreshes every 15s"}
          </span>
          <button
            type="button"
            onClick={() => void loadTrip()}
            disabled={refreshing}
            className="rounded-md border border-line px-2.5 py-1 font-medium text-ink hover:border-brand disabled:opacity-60"
          >
            {refreshing ? "Refreshing…" : "Refresh now"}
          </button>
        </div>
      </div>

      {/* Recorded / simulated notice */}
      <div className="rounded-xl border border-line bg-surface px-4 py-3 text-xs text-muted">
        <strong className="font-semibold text-ink">Note:</strong> Replay demos use recorded
        RailRadar updates, and unmeasured station change times, fog spreads, and safety margins use
        simulated assumptions.
      </div>

      {/* SNS email confirmation reminder & Telegram chat note */}
      {trip.contact.email && (
        <div className="rounded-xl border border-watch bg-watch-soft px-4 py-3 text-sm text-watch">
          <strong className="font-semibold">Check your email:</strong> the first time an address is
          used, AWS sends a confirmation link to{" "}
          <span className="font-medium underline">{trip.contact.email}</span>. Accept it before
          alerts can arrive; you only do this once.
        </div>
      )}
      {trip.contact.telegramChatId && (
        <div className="rounded-xl border border-line bg-surface px-4 py-3 text-xs text-muted">
          Also sending alerts to Telegram chat ID{" "}
          <span className="font-mono text-ink">{trip.contact.telegramChatId}</span> (open the bot
          and press Start if you haven't started a chat yet).
        </div>
      )}

      {/* Background refresh error banner */}
      {error && (
        <div
          className="rounded-xl border border-missed bg-missed-soft px-4 py-3 text-sm text-missed"
          role="alert"
        >
          Couldn't refresh latest API data: {error}
        </div>
      )}

      {/* Waiting for first verdict */}
      {!activeVerdict && (
        <div className="rounded-xl border border-line bg-surface p-5">
          <h2 className="text-lg font-semibold text-ink">Working out your first estimate…</h2>
          <p className="mt-1 text-sm text-muted">
            We've started watching both trains. Your first connection verdict will appear here
            shortly.
          </p>
        </div>
      )}

      {/* Insufficient-data state */}
      {activeVerdict && insufficient && (
        <div className="rounded-xl border border-watch bg-watch-soft p-5 text-watch" role="status">
          <h2 className="text-lg font-bold">Insufficient data for a reliable estimate</h2>
          <p className="mt-1 text-sm">{activeVerdict.reason}</p>
          <p className="mt-2 text-xs opacity-90">
            Data source: {activeVerdict.sourceLine} · Updated{" "}
            {formatIstTime(activeVerdict.updatedAt)} IST
          </p>
        </div>
      )}

      {/* Main verdict card */}
      {activeVerdict && !insufficient && (
        <>
          <div className="space-y-4 rounded-xl border border-line bg-surface p-4 sm:p-5">
            {stateCopy && (
              <div>
                <p className="text-lg font-bold text-ink">{stateCopy.headline}</p>
                <p className="text-sm text-muted">{stateCopy.guidance}</p>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-line bg-canvas p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted">
                  Chance of making it
                </p>
                <p className="mt-1 text-3xl font-bold tabular-nums text-ink">{makeChancePct}%</p>
                <p className="text-xs text-muted">
                  {Math.round(activeVerdict.missProbability * 100)}% risk of missing
                </p>
              </div>

              <div className="rounded-lg border border-line bg-canvas p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted">
                  Arrival window at {trip.changeStation}
                </p>
                <p className="mt-1 text-lg font-bold tabular-nums text-ink">
                  {formatIstTime(activeVerdict.arrivalRange.p10)} –{" "}
                  {formatIstTime(activeVerdict.arrivalRange.p90)} IST
                </p>
                <p className="text-xs text-muted">
                  Expected {formatIstTime(activeVerdict.arrivalRange.p50)} IST · Change time ~
                  {Math.round(activeVerdict.transferMinutes.p50)} min
                </p>
              </div>
            </div>

            {/* Data source & freshness + phone GPS fallback */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-canvas px-3 py-2.5">
              <div className="text-sm">
                <span className="font-medium text-ink">Source:</span>{" "}
                <span className={isStaleOrEstimate ? "font-semibold text-risk" : "text-ink"}>
                  {activeVerdict.sourceLine}
                </span>
                <span className="ml-2 text-xs text-muted">
                  (updated {formatIstTime(activeVerdict.updatedAt)} IST)
                </span>
              </div>
              <button
                type="button"
                onClick={sendPhoneLocation}
                disabled={sendingGps}
                className="min-h-10 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                {sendingGps ? "Sending GPS…" : "Share phone GPS"}
              </button>
            </div>
            {gpsStatus && <p className="text-xs text-muted">{gpsStatus}</p>}

            {/* 2-3 reasons from verdict */}
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">
                Why we think this
              </h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink">
                {buildVerdictReasons(trip, activeVerdict).map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          </div>

          {/* Next trains & Decide by */}
          <div className="space-y-3 rounded-xl border border-line bg-surface p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-ink">Next trains if you miss it</h2>
              {activeVerdict.decideBy && (
                <span className="rounded-full bg-risk-soft px-3 py-1 text-xs font-semibold text-risk">
                  Decide by {formatIstTime(activeVerdict.decideBy)} IST
                </span>
              )}
            </div>

            {activeVerdict.alternatives.length > 0 ? (
              <ul className="space-y-2.5">
                {activeVerdict.alternatives.map((alt) => {
                  const pct = Math.round(alt.makeProbability * 100);
                  const isSafe = alt.makeProbability >= SAFE_ALTERNATIVE_PROBABILITY;
                  return (
                    <li
                      key={`${alt.trainNumber}-${alt.departure}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas p-3"
                    >
                      <div>
                        <p className="font-semibold text-ink">
                          Train {alt.trainNumber} · leaves {formatIstTime(alt.departure)} IST
                        </p>
                        <p className="text-xs text-muted">
                          {alt.expectedArrival
                            ? `Scheduled arrival ${formatIstTime(alt.expectedArrival)} IST · `
                            : ""}
                          scheduled, live delay unknown
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold tabular-nums text-ink">{pct}%</span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            isSafe ? "bg-ok-soft text-ok" : "bg-risk-soft text-risk"
                          }`}
                        >
                          {isSafe ? "Safe" : "Risky"}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="rounded-lg border border-line bg-canvas p-3 text-sm text-muted">
                No viable later service met the safety margin (scheduled, live delay unknown).
              </p>
            )}
          </div>
        </>
      )}

      {/* Demo replay & outage switch controls */}
      <details className="rounded-xl border border-line bg-surface p-4 text-sm">
        <summary className="cursor-pointer font-semibold text-ink">
          Demo replay & outage controls (for video)
        </summary>
        <div className="mt-3 space-y-4">
          {/* Time slider over real API snapshots polled in this session */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted">
              <span>API snapshot timeline ({snapshots.length} captured)</span>
              {isScrubbing && (
                <button
                  type="button"
                  onClick={() => setSelectedIdx(null)}
                  className="font-semibold text-brand underline"
                >
                  Back to latest
                </button>
              )}
            </div>
            {snapshots.length > 1 ? (
              <input
                type="range"
                min={0}
                max={snapshots.length - 1}
                value={selectedIdx ?? snapshots.length - 1}
                onChange={(e) => setSelectedIdx(Number(e.target.value))}
                aria-label="Replay snapshot time slider"
                className="w-full accent-brand"
              />
            ) : (
              <p className="text-xs text-muted">
                Slider activates once multiple updates arrive from the API during a replay.
              </p>
            )}
          </div>

          {/* Outage switch generating the replayer payload */}
          <div className="space-y-2 border-t border-line pt-3">
            <label className="flex items-center justify-between gap-3">
              <span>
                <span className="block font-medium text-ink">Simulate RailRadar outage window</span>
                <span className="block text-xs text-muted">
                  No HTTP replay route exists in trips.openapi.yaml yet; toggles the{" "}
                  <code>fault</code> block for <code>fogmode-dev-replayer</code>.
                </span>
              </span>
              <input
                type="checkbox"
                checked={outageSwitch}
                onChange={(e) => {
                  setOutageSwitch(e.target.checked);
                  setCopiedPayload(false);
                }}
                className="h-5 w-5 accent-brand"
              />
            </label>
            <pre className="overflow-x-auto rounded-lg border border-line bg-canvas p-2.5 text-xs text-ink">
              {replayPayload}
            </pre>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard?.writeText(replayPayload);
                setCopiedPayload(true);
              }}
              className="rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs font-medium text-ink hover:border-brand"
            >
              {copiedPayload ? "Copied replay.json" : "Copy replay.json"}
            </button>
          </div>
        </div>
      </details>
    </section>
  );
}
