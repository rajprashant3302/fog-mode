/**
 * Plain helpers that turn a trip and its verdict into what the verdict page shows. No React, so
 * each rule is easy to read and test on its own.
 */
import {
  type AlertState,
  type ConnectionVerdict,
  connectionsOf,
  INSUFFICIENT_DATA_PREFIX,
  type Leg,
  type Trip,
  type Verdict,
} from "@fogmode/contracts";

export function stateCopy(
  state: AlertState,
  station: string,
  changes: number,
): { headline: string; guidance: string } {
  switch (state) {
    case "ON_TRACK":
      return {
        headline:
          changes > 1
            ? "You're on track for every change."
            : "You're on track to make your connection.",
        guidance: "Nothing to do. We'll tell you the moment that changes.",
      };
    case "WATCH":
      return {
        headline: `Your change at ${station} is getting tight.`,
        guidance: "Nothing to do yet. Keep this page open or wait for an alert.",
      };
    case "AT_RISK":
      return {
        headline: `Your change at ${station} is at risk.`,
        guidance: "Look over the backup trains below before the decide-by time.",
      };
    case "LIKELY_MISSED":
      return {
        headline: `You'll probably miss your change at ${station}.`,
        guidance: "Plan on one of the backup trains below instead.",
      };
    case "MADE":
      return {
        headline: changes > 1 ? "You made every change." : "You made your connection.",
        guidance: "Enjoy the rest of the journey.",
      };
    case "MISSED":
      return {
        headline: `You missed your change at ${station}.`,
        guidance: "Your onward train has left. The next trains from there are below.",
      };
  }
}

/** 23:40, in Indian time whatever the device's zone. */
export function formatIstTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
}

export const minutesBetween = (fromIso: string, toIso: string) =>
  Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000);

export const percent = (probability: number) =>
  Math.max(0, Math.min(100, Math.round(probability * 100)));

export function isInsufficient(connection: ConnectionVerdict): boolean {
  return connection.reason.startsWith(INSUFFICIENT_DATA_PREFIX);
}

/** Minutes late at the change, on the median estimate. Null without a timetable. */
export function expectedDelayMinutes(connection: ConnectionVerdict): number | null {
  if (!connection.scheduledArrival) return null;
  return minutesBetween(connection.scheduledArrival, connection.arrivalRange.p50);
}

/**
 * Minutes to spare at the change on the median estimate: the onward train's departure minus the
 * expected arrival and the time to change platforms. Negative means short.
 */
export function spareMinutes(connection: ConnectionVerdict): number | null {
  if (!connection.scheduledDeparture) return null;
  return (
    minutesBetween(connection.arrivalRange.p50, connection.scheduledDeparture) -
    Math.round(connection.transferMinutes.p50)
  );
}

/** A change after a missed one no longer applies: the passenger isn't on that train any more. */
export function isOffPlan(verdict: Verdict, index: number): boolean {
  return verdict.connections.slice(0, index).some((connection) => connection.state === "MISSED");
}

export interface JourneyRow {
  leg: Leg;
  /** 1-based, as the passenger counts trains. */
  number: number;
  /** The change at the end of this leg, if it isn't the last. */
  change: { index: number; station: string; verdict: ConnectionVerdict | undefined } | null;
  /** When this train leaves its first station for this passenger, when known. */
  departs: string | null;
  /** When it reaches the change at its end, when known. */
  arrives: string | null;
}

/** The journey as the page draws it: each train, then the change it ends at. */
export function journeyRows(trip: Trip, verdict: Verdict | null): JourneyRow[] {
  const changes = connectionsOf(trip.legs);
  return trip.legs.map((leg, index) => {
    const change = changes[index];
    const before = index > 0 ? verdict?.connections[index - 1] : undefined;
    const after = change ? verdict?.connections[change.index] : undefined;
    return {
      leg,
      number: index + 1,
      change: change ? { index: change.index, station: change.station, verdict: after } : null,
      departs: before?.scheduledDeparture ?? null,
      arrives: after?.scheduledArrival ?? null,
    };
  });
}

/** Every station of the journey in order: where it starts, each change, where it ends. */
export function routeStations(trip: Trip): string[] {
  return [trip.legs[0].fromStation, ...trip.legs.map((leg) => leg.toStation)];
}

export function addMinutesIso(iso: string, minutes: number): string {
  const shifted = new Date(Date.parse(iso) + minutes * 60_000);
  const istMs = shifted.getTime() + 330 * 60_000;
  return `${new Date(istMs).toISOString().slice(0, 19)}+05:30`;
}

/** The body for scripts/replay: every run of the trip, optionally with a RailRadar outage. */
/**
 * Where the demo outage starts: an hour before the first change, inside the recorded night. The
 * latest verdict is usually after the last recording, so an outage from there would hit nothing.
 */
export function outageStartIso(trip: Trip, verdict: Verdict | null): string {
  const firstArrival = verdict?.connections[0]?.scheduledArrival;
  return firstArrival ? addMinutesIso(firstArrival, -60) : trip.createdAt;
}

export function buildReplayPayload(trip: Trip, outageEnabled: boolean, baseIso: string): string {
  const payload: Record<string, unknown> = {
    runs: trip.legs.map((leg) => ({ trainNumber: leg.trainNumber, startDate: leg.startDate })),
    speed: 120,
  };
  if (outageEnabled) {
    payload.fault = { apiDownFrom: baseIso, apiDownUntil: addMinutesIso(baseIso, 30) };
  }
  return JSON.stringify(payload, null, 2);
}
