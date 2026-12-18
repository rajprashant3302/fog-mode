/**
 * The verdict: will they make the connection, how sure are we, and what to do if not.
 * Owner: Prashant.
 */
import type { Trip } from "@fogmode/contracts";
import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { AlertBadge } from "../../components/AlertBadge";
import { ApiRequestError, api } from "../../lib/api";

const REFRESH_MS = 30_000;

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });

export function VerdictPage() {
  const { tripId = "" } = useParams();
  const [trip, setTrip] = useState<Trip | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const next = await api.getTrip(tripId);
        if (!cancelled) {
          setTrip(next);
          setError(null);
        }
      } catch (caught) {
        if (!cancelled)
          setError(caught instanceof ApiRequestError ? caught.message : "Something went wrong");
      }
    };
    void load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [tripId]);

  if (error && !trip) return <p role="alert">{error}</p>;
  if (!trip) return <p>Loading your trip…</p>;

  const { verdict } = trip;
  // TODO(prashant): design this page: the arrival range against the departure, the decide-by
  // time, and the next trains. Show the source line prominently so people know how fresh it is.
  return (
    <section>
      <h1>
        {trip.legs[0].trainNumber} → {trip.legs[1].trainNumber} at {trip.changeStation}
      </h1>
      <AlertBadge state={trip.alertState} />
      {verdict ? (
        <>
          <p className="verdict__chance">
            {Math.round(verdict.missProbability * 100)}% chance of missing it
          </p>
          <p>{verdict.reason}</p>
          <p className="verdict__source">{verdict.sourceLine}</p>
          {verdict.decideBy && <p>Decide by {timeOf(verdict.decideBy)}</p>}
          {verdict.alternatives.length > 0 && (
            <>
              <h2>If you miss it</h2>
              <ul>
                {verdict.alternatives.map((alternative) => (
                  <li key={alternative.trainNumber}>
                    {alternative.trainNumber} at {timeOf(alternative.departure)} (
                    {Math.round(alternative.makeProbability * 100)}% likely to make it)
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <p>Working out your first estimate…</p>
      )}
      {error && <p className="verdict__stale">Couldn't refresh: {error}</p>}
    </section>
  );
}
