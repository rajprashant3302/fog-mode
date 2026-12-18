import type { AlertState, Trip, Verdict } from "@fogmode/contracts";

export const PLAIN_STATE_COPY: Record<AlertState, { headline: string; guidance: string }> = {
  ON_TRACK: {
    headline: "You're on track to make your second train.",
    guidance: "Keep watching occasionally; no action needed right now.",
  },
  WATCH: {
    headline: "Connection is getting tight.",
    guidance: "Keep an eye on updates as your first train approaches the junction.",
  },
  AT_RISK: {
    headline: "Connection is at risk.",
    guidance: "Review the next backup trains below before your decide-by time.",
  },
  LIKELY_MISSED: {
    headline: "You're likely to miss your second train.",
    guidance: "Plan around one of the backup services below instead.",
  },
  MADE: {
    headline: "Connection made.",
    guidance: "Your second train departed after you had enough time to transfer.",
  },
  MISSED: {
    headline: "Connection missed.",
    guidance: "Your second train has already left; check the next trains below.",
  },
};

export function formatIstTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
}

export function isInsufficientData(verdict: Verdict | null): boolean {
  if (!verdict) return false;
  return verdict.reason.toLowerCase().startsWith("insufficient data");
}

/** Extract 2-3 readable reasons from the API verdict without inventing facts. */
export function buildVerdictReasons(trip: Trip, verdict: Verdict): string[] {
  const sentences = verdict.reason
    .split(/(?<=[.!?])\s+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const reasons = [...sentences];
  if (reasons.length < 2) {
    reasons.push(
      `Expected arrival at ${trip.changeStation}: ${formatIstTime(verdict.arrivalRange.p10)}–${formatIstTime(verdict.arrivalRange.p90)} IST (median ${formatIstTime(verdict.arrivalRange.p50)}).`,
    );
  }
  if (reasons.length < 3) {
    reasons.push(
      `Estimated platform change time: ~${Math.round(verdict.transferMinutes.p50)} min (range ${Math.round(verdict.transferMinutes.p10)}–${Math.round(verdict.transferMinutes.p90)} min).`,
    );
  }
  return reasons.slice(0, 3);
}

export function addMinutesIso(iso: string, minutes: number): string {
  const shifted = new Date(Date.parse(iso) + minutes * 60_000);
  const istMs = shifted.getTime() + 330 * 60_000;
  return `${new Date(istMs).toISOString().slice(0, 19)}+05:30`;
}

export function buildReplayPayload(trip: Trip, outageEnabled: boolean, baseIso: string): string {
  const payload: Record<string, unknown> = {
    runs: trip.legs.map((leg) => ({
      trainNumber: leg.trainNumber,
      startDate: leg.startDate,
    })),
    speed: 120,
  };
  if (outageEnabled) {
    payload.fault = {
      apiDownFrom: baseIso,
      apiDownUntil: addMinutesIso(baseIso, 30),
    };
  }
  return JSON.stringify(payload, null, 2);
}
