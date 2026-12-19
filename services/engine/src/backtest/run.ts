/**
 * Held-out backtest comparing the naive rule ("alert if delay > 30 min") against the Fog Mode
 * engine on N simulated trips. Uses a synthetic seed independent of any threshold examples.
 */
import {
  type AlertState,
  connectionsOf,
  type TrainRunUpdated,
  type Trip,
} from "@fogmode/contracts";
import { shouldPush } from "../alerts/policy";
import { FINAL_STATES, nextState } from "../alerts/states";
import {
  computeDecideBy,
  rankAlternativesDetailed,
  toContractAlternatives,
} from "../alternatives/ranking";
import { minutesBetween, parseIso, toIstIso } from "../lib/clock";
import { seededRandom } from "../model/random";
import { connectionReference, simulateConnection } from "../model/simulate";

export interface BacktestTick {
  nowIso: string;
  leg1Update: TrainRunUpdated;
  leg2Update: TrainRunUpdated;
  freshReport: boolean;
}

export interface SimulatedBacktestTrip {
  trip: Trip;
  actualMissed: boolean;
  actualDepartureIso: string;
  scenarioTag: string;
  ticks: BacktestTick[];
}

export interface RuleMetrics {
  rule: string;
  trips: number;
  missedTotal: number;
  missedWithoutWarning: number;
  falseAlarms: number;
  warnedCount: number;
  avgWarningMinutesBeforeDeparture: number;
}

export interface WorseCaseExample {
  tripId: string;
  scenarioTag: string;
  reasonWorse: string;
  naiveWarned: boolean;
  engineWarned: boolean;
  actualMissed: boolean;
}

export interface BacktestSummary {
  tripsCount: number;
  metrics: [RuleMetrics, RuleMetrics];
  worseCases: WorseCaseExample[];
}

const BASE_NIGHT_MS = Date.parse("2026-12-22T20:00:00+05:30");

function isoOffsetMinutes(baseMs: number, offsetMinutes: number): string {
  return toIstIso(new Date(baseMs + offsetMinutes * 60_000));
}

/** Generate N held-out synthetic winter-fog connection trips with ground-truth outcomes. */
export function generateBacktestTrips(
  count = 60,
  seed = "backtest-heldout-2026-12-22",
): SimulatedBacktestTrip[] {
  const rng = seededRandom(seed, "2026-12-22T20:00:00+05:30");
  const trips: SimulatedBacktestTrip[] = [];

  for (let i = 0; i < count; i += 1) {
    const tripId = `bt_trip_${String(i + 1).padStart(3, "0")}`;
    const leg1SchedArrOffset = 120 + Math.floor(rng() * 60); // 22:00 - 23:00

    const personFactors = ["light", "luggage", "elderly", "wheelchair"] as const;
    const personFactor = personFactors[i % personFactors.length] ?? "light";
    const trueTransfer =
      personFactor === "light"
        ? 7 + rng() * 4
        : personFactor === "luggage"
          ? 10 + rng() * 5
          : 14 + rng() * 8;

    // Held-out scenarios: tight misses under 30m, wide gaps over 30m, outages, recoveries.
    const pattern = i % 5;
    let scheduledGap: number;
    let finalLeg1Delay: number;
    let initialLeg1Delay: number;
    let hasOutageWindow = false;
    let hasPhoneRecovery = false;
    let scenarioTag: string;

    if (pattern === 0) {
      // Moderate delay (18-28m) on tight gap (26-38m): naive >30m misses many of these!
      scheduledGap = 26 + Math.floor(rng() * 13);
      initialLeg1Delay = 16 + Math.floor(rng() * 10);
      finalLeg1Delay = initialLeg1Delay + 4 + Math.floor(rng() * 7);
      scenarioTag = "moderate-delay-tight-gap";
    } else if (pattern === 1) {
      // Large delay (34-48m) on wide gap (70-95m): naive false alarms!
      scheduledGap = 70 + Math.floor(rng() * 26);
      initialLeg1Delay = 34 + Math.floor(rng() * 14);
      finalLeg1Delay = initialLeg1Delay - 4 + Math.floor(rng() * 8);
      scenarioTag = "large-delay-wide-gap";
    } else if (pattern === 2) {
      // Fog buildup with API outage and optional phone GPS recovery on medium gap
      scheduledGap = 42 + Math.floor(rng() * 20);
      initialLeg1Delay = 18 + Math.floor(rng() * 15);
      finalLeg1Delay = initialLeg1Delay + 15 + Math.floor(rng() * 20);
      hasOutageWindow = true;
      hasPhoneRecovery = i % 2 === 0;
      scenarioTag = hasPhoneRecovery ? "outage-then-phone" : "prolonged-outage";
    } else if (pattern === 3) {
      // Delay starts moderate/high on medium gap (48-62m) and recovers before junction
      scheduledGap = 48 + Math.floor(rng() * 15);
      initialLeg1Delay = 24 + Math.floor(rng() * 10);
      finalLeg1Delay = Math.max(5, initialLeg1Delay - 16);
      scenarioTag = "early-delay-recovery";
    } else {
      // Prolonged stale delay > 30m during outage on tight-medium gap (35-52m)
      scheduledGap = 35 + Math.floor(rng() * 18);
      initialLeg1Delay = 34 + Math.floor(rng() * 8);
      finalLeg1Delay = initialLeg1Delay + 10;
      hasOutageWindow = true;
      hasPhoneRecovery = false;
      scenarioTag = "stale-over-30-tight";
    }

    const leg2SchedDepOffset = leg1SchedArrOffset + scheduledGap;

    const trueLeg2Delay = rng() < 0.35 ? Math.floor(rng() * 25) : 0;
    const actualArrivalOffset = leg1SchedArrOffset + finalLeg1Delay;
    const actualDepartureOffset = leg2SchedDepOffset + trueLeg2Delay;
    const actualMissed = actualArrivalOffset + trueTransfer > actualDepartureOffset;

    const leg1SchedArrIso = isoOffsetMinutes(BASE_NIGHT_MS, leg1SchedArrOffset);
    const leg2SchedDepIso = isoOffsetMinutes(BASE_NIGHT_MS, leg2SchedDepOffset);
    const actualDepartureIso = isoOffsetMinutes(BASE_NIGHT_MS, actualDepartureOffset);

    const trip: Trip = {
      schemaVersion: 2,
      tripId,
      createdAt: isoOffsetMinutes(BASE_NIGHT_MS, 0),
      expiresAt: Math.floor(BASE_NIGHT_MS / 1000) + 86_400,
      contact: { email: null, telegramChatId: null },
      personFactor,
      legs: [
        {
          trainNumber: `BT1${String(i + 1).padStart(2, "0")}`,
          startDate: "2026-12-22",
          runId: `BT1${String(i + 1).padStart(2, "0")}#2026-12-22`,
          fromStation: "BT_ORG",
          toStation: "BT_CHG",
          coach: null,
        },
        {
          trainNumber: `BT2${String(i + 1).padStart(2, "0")}`,
          startDate: "2026-12-22",
          runId: `BT2${String(i + 1).padStart(2, "0")}#2026-12-22`,
          fromStation: "BT_CHG",
          toStation: "BT_DST",
          coach: null,
        },
      ],
      reference: {
        fetchedAt: isoOffsetMinutes(BASE_NIGHT_MS, 0),
        delayProfiles: {},
        connections: [
          {
            station: "BT_CHG",
            arriving: null,
            departing: null,
            alternatives: [
              {
                trainNumber: `BT_ALT_${i + 1}`,
                scheduledDeparture: isoOffsetMinutes(BASE_NIGHT_MS, leg2SchedDepOffset + 75),
                scheduledArrival: isoOffsetMinutes(BASE_NIGHT_MS, leg2SchedDepOffset + 255),
              },
            ],
            platformCount: 6,
          },
        ],
      },
      verdict: null,
      alertState: null,
      pushCount: 0,
    };

    const ticks: BacktestTick[] = [];
    const tickLeadOffsets = [-110, -90, -70, -55, -40, -25, -12];
    let lastLiveDelay = initialLeg1Delay;
    let lastObservedOffset = leg2SchedDepOffset + (tickLeadOffsets[0] ?? -110) - 2;

    for (let tIdx = 0; tIdx < tickLeadOffsets.length; tIdx += 1) {
      const lead = tickLeadOffsets[tIdx] ?? -12;
      const tickOffset = leg2SchedDepOffset + lead;
      if (tickOffset >= actualDepartureOffset) continue;

      const progress = tIdx / (tickLeadOffsets.length - 1);
      const currentTrueDelay = Math.round(
        initialLeg1Delay + (finalLeg1Delay - initialLeg1Delay) * progress,
      );

      let source: TrainRunUpdated["source"] = "live";
      let reportedDelay = currentTrueDelay;
      let observedOffset = tickOffset - 2;

      if (hasOutageWindow && tIdx >= 1 && tIdx <= 4) {
        if (hasPhoneRecovery && tIdx === 4) {
          source = "phone";
          reportedDelay = currentTrueDelay;
          observedOffset = tickOffset - 1;
          lastLiveDelay = reportedDelay;
          lastObservedOffset = observedOffset;
        } else {
          source = "stale";
          reportedDelay = lastLiveDelay;
          observedOffset = lastObservedOffset;
        }
      } else {
        lastLiveDelay = currentTrueDelay;
        lastObservedOffset = observedOffset;
      }

      const nowIso = isoOffsetMinutes(BASE_NIGHT_MS, tickOffset);
      const leg1Update: TrainRunUpdated = {
        schemaVersion: 2,
        runId: trip.legs[0].runId,
        trainNumber: trip.legs[0].trainNumber,
        startDate: trip.legs[0].startDate,
        now: nowIso,
        source,
        observedAt: isoOffsetMinutes(BASE_NIGHT_MS, observedOffset),
        delayMinutes: reportedDelay,
        lastStation: { code: "BT_UP", sequence: 10 + tIdx * 2 },
        stops: [
          {
            code: "BT_CHG",
            sequence: 30,
            scheduledArrival: leg1SchedArrIso,
            scheduledDeparture: isoOffsetMinutes(BASE_NIGHT_MS, leg1SchedArrOffset + 10),
            actualArrival: null,
            actualDeparture: null,
            platform: null,
          },
        ],
        exceptions: [],
        error:
          source === "stale"
            ? { code: "SERVICE_UNAVAILABLE", httpStatus: 503, consecutiveFailures: tIdx }
            : null,
      };

      const leg2Update: TrainRunUpdated = {
        schemaVersion: 2,
        runId: trip.legs[1].runId,
        trainNumber: trip.legs[1].trainNumber,
        startDate: trip.legs[1].startDate,
        now: nowIso,
        source: "live",
        observedAt: isoOffsetMinutes(BASE_NIGHT_MS, tickOffset - 3),
        delayMinutes: Math.round(trueLeg2Delay * Math.min(1, progress + 0.3)),
        lastStation: { code: "BT_UP2", sequence: 5 + tIdx },
        stops: [
          {
            code: "BT_CHG",
            sequence: 12,
            scheduledArrival: isoOffsetMinutes(BASE_NIGHT_MS, leg2SchedDepOffset - 10),
            scheduledDeparture: leg2SchedDepIso,
            actualArrival: null,
            actualDeparture: null,
            platform: null,
          },
        ],
        exceptions: [],
        error: null,
      };

      ticks.push({
        nowIso,
        leg1Update,
        leg2Update,
        freshReport: source === "live" || source === "phone",
      });
    }

    trips.push({ trip, actualMissed, actualDepartureIso, scenarioTag, ticks });
  }

  return trips;
}

export function runBacktest(trips: readonly SimulatedBacktestTrip[]): BacktestSummary {
  let naiveMissedNoWarn = 0;
  let naiveFalseAlarms = 0;
  const naiveWarnLeads: number[] = [];

  let engineMissedNoWarn = 0;
  let engineFalseAlarms = 0;
  const engineWarnLeads: number[] = [];

  let missedTotal = 0;
  const worseCases: WorseCaseExample[] = [];

  for (const item of trips) {
    if (item.actualMissed) missedTotal += 1;
    const departureDate = parseIso(item.actualDepartureIso);

    // 1. Naive rule: alert if delay > 30 min
    let naiveWarnAt: Date | null = null;
    for (const tick of item.ticks) {
      if ((tick.leg1Update.delayMinutes ?? 0) > 30) {
        naiveWarnAt = parseIso(tick.nowIso);
        break;
      }
    }
    if (naiveWarnAt) {
      naiveWarnLeads.push(minutesBetween(naiveWarnAt, departureDate));
      if (!item.actualMissed) naiveFalseAlarms += 1;
    } else if (item.actualMissed) {
      naiveMissedNoWarn += 1;
    }

    // 2. Fog Mode engine, on the trip's one change of trains
    const [connection] = connectionsOf(item.trip.legs);
    if (!connection) continue;
    let currentState: AlertState | null = null;
    let pushCount = 0;
    let prevRec: string | null = null;
    let engineWarnAt: Date | null = null;

    for (const tick of item.ticks) {
      const now = parseIso(tick.nowIso);
      const sim = simulateConnection({
        trip: item.trip,
        connection,
        arrivingUpdate: tick.leg1Update,
        departingUpdate: tick.leg2Update,
        now,
      });
      if (sim.kind !== "ok") continue;

      const ranking = rankAlternativesDetailed(
        connectionReference(item.trip, connection).alternatives,
        sim.readyAtSamples,
      );
      const alts = toContractAlternatives(ranking.options);
      const next: AlertState = sim.overrideState
        ? sim.overrideState
        : nextState(currentState ?? "ON_TRACK", sim.missProbability, {
            freshReport: tick.freshReport,
          });
      const decideByIso = computeDecideBy({
        onwardDepartureIso: tick.leg2Update.stops[0]?.scheduledDeparture ?? null,
        bestAlternativeDepartureIso: alts[0]?.departure ?? null,
        isFinal: FINAL_STATES.has(next),
      });
      const currRec = alts[0]?.trainNumber ?? null;
      const push = shouldPush({
        previous: currentState,
        current: next,
        previousRecommendedTrain: prevRec,
        recommendedTrain: currRec,
        pushCount,
        now,
        decideBy: decideByIso ? parseIso(decideByIso) : null,
      });

      if (push) {
        pushCount += 1;
        if (!engineWarnAt && (next === "AT_RISK" || next === "LIKELY_MISSED" || next === "WATCH")) {
          engineWarnAt = now;
        }
      }
      currentState = next;
      prevRec = currRec;
    }

    if (engineWarnAt) {
      engineWarnLeads.push(minutesBetween(engineWarnAt, departureDate));
      if (!item.actualMissed) engineFalseAlarms += 1;
    } else if (item.actualMissed) {
      engineMissedNoWarn += 1;
    }

    // Track cases where our engine performed worse than the naive >30m rule.
    if (item.actualMissed && naiveWarnAt && !engineWarnAt) {
      worseCases.push({
        tripId: item.trip.tripId,
        scenarioTag: item.scenarioTag,
        reasonWorse:
          "Missed connection got no engine push (stale feed blocked escalation past WATCH before departure), while delay > 30 alerted.",
        naiveWarned: true,
        engineWarned: false,
        actualMissed: true,
      });
    } else if (!item.actualMissed && !naiveWarnAt && engineWarnAt) {
      worseCases.push({
        tripId: item.trip.tripId,
        scenarioTag: item.scenarioTag,
        reasonWorse:
          "Connection succeeded after early delay recovery, while engine's fog-widened tail fired a false alarm and delay <= 30 stayed silent.",
        naiveWarned: false,
        engineWarned: true,
        actualMissed: false,
      });
    }
  }

  const avg = (arr: number[]) =>
    arr.length === 0 ? 0 : Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10;

  return {
    tripsCount: trips.length,
    metrics: [
      {
        rule: "Naive (delay > 30 min)",
        trips: trips.length,
        missedTotal,
        missedWithoutWarning: naiveMissedNoWarn,
        falseAlarms: naiveFalseAlarms,
        warnedCount: naiveWarnLeads.length,
        avgWarningMinutesBeforeDeparture: avg(naiveWarnLeads),
      },
      {
        rule: "Fog Mode engine",
        trips: trips.length,
        missedTotal,
        missedWithoutWarning: engineMissedNoWarn,
        falseAlarms: engineFalseAlarms,
        warnedCount: engineWarnLeads.length,
        avgWarningMinutesBeforeDeparture: avg(engineWarnLeads),
      },
    ],
    worseCases,
  };
}

export function formatBacktestReport(
  summary: BacktestSummary,
  meta?: { seed?: string; commitHash?: string; label?: string },
): string {
  const label = meta?.label ?? "simulated data, not real-world accuracy";
  const lines: string[] = [
    `Fog Mode Backtest (${summary.tripsCount} trips — ${label})`,
    ...(meta?.seed ? [`Seed: ${meta.seed}`] : []),
    ...(meta?.commitHash ? [`Git commit: ${meta.commitHash}`] : []),
    "",
    "| Rule | Missed w/o warning | False alarms | Avg warning before departure |",
    "| --- | ---: | ---: | ---: |",
  ];
  for (const row of summary.metrics) {
    lines.push(
      `| ${row.rule} | ${row.missedWithoutWarning}/${row.missedTotal} | ${row.falseAlarms} | ${row.avgWarningMinutesBeforeDeparture} min |`,
    );
  }
  lines.push("");
  if (summary.worseCases.length > 0) {
    lines.push(`Trips where engine did worse (${summary.worseCases.length}):`);
    for (const worse of summary.worseCases) {
      lines.push(`- ${worse.tripId} (${worse.scenarioTag}): ${worse.reasonWorse}`);
    }
  } else {
    lines.push("No trip in this run showed the engine doing worse than naive.");
  }
  return lines.join("\n");
}

const FINAL_NIGHT_MS = Date.parse("2026-12-23T20:00:00+05:30");

/**
 * Distinct 120-trip synthetic winter-fog set for final evaluation after engine freeze.
 * Uses seed "backtest-final-2026-12-23", synthetic stations BF_*, and a broader mix of
 * continuous delays, late fog surges, outages, and early recoveries.
 */
export function generateFinalBacktestTrips(
  count = 120,
  seed = "backtest-final-2026-12-23",
): SimulatedBacktestTrip[] {
  const rng = seededRandom(seed, "2026-12-23T20:00:00+05:30");
  const trips: SimulatedBacktestTrip[] = [];
  const personFactors = ["light", "luggage", "elderly", "wheelchair"] as const;

  for (let i = 0; i < count; i += 1) {
    const tripId = `bt_final_${String(i + 1).padStart(3, "0")}`;
    const leg1SchedArrOffset = 90 + Math.floor(rng() * 90);
    const scheduledGap = 20 + Math.floor(rng() * 65); // 20 - 84 min continuous spread
    const leg2SchedDepOffset = leg1SchedArrOffset + scheduledGap;
    const personFactor = personFactors[Math.floor(rng() * personFactors.length)] ?? "light";

    const trueTransfer =
      personFactor === "light"
        ? 8 + rng() * 5
        : personFactor === "luggage"
          ? 12 + rng() * 6
          : 15 + rng() * 9;

    const regime = Math.floor(rng() * 4);
    let initialLeg1Delay: number;
    let finalLeg1Delay: number;
    let hasOutage = false;
    let phoneAtTick = -1;
    let scenarioTag: string;

    if (regime === 0) {
      // Gradual winter fog drift
      initialLeg1Delay = 5 + Math.floor(rng() * 35);
      finalLeg1Delay = Math.max(0, initialLeg1Delay + Math.floor(rng() * 28) - 6);
      scenarioTag = "winter-fog-drift";
    } else if (regime === 1) {
      // Sudden late surge in last hour
      initialLeg1Delay = 5 + Math.floor(rng() * 20);
      finalLeg1Delay = initialLeg1Delay + 18 + Math.floor(rng() * 25);
      scenarioTag = "late-fog-surge";
    } else if (regime === 2) {
      // RailRadar outage window with or without phone GPS fix
      initialLeg1Delay = 12 + Math.floor(rng() * 32);
      finalLeg1Delay = Math.max(0, initialLeg1Delay + Math.floor(rng() * 24) - 4);
      hasOutage = true;
      phoneAtTick = rng() < 0.5 ? 4 : -1;
      scenarioTag = phoneAtTick >= 0 ? "outage-with-phone" : "outage-no-phone";
    } else {
      // Delay partially recovers before junction
      initialLeg1Delay = 22 + Math.floor(rng() * 24);
      finalLeg1Delay = Math.max(0, initialLeg1Delay - (10 + Math.floor(rng() * 14)));
      scenarioTag = "partial-recovery";
    }

    const trueLeg2Delay = rng() < 0.4 ? Math.floor(rng() * 30) : 0;
    const actualArrivalOffset = leg1SchedArrOffset + finalLeg1Delay;
    const actualDepartureOffset = leg2SchedDepOffset + trueLeg2Delay;
    const actualMissed = actualArrivalOffset + trueTransfer > actualDepartureOffset;

    const leg1SchedArrIso = isoOffsetMinutes(FINAL_NIGHT_MS, leg1SchedArrOffset);
    const leg2SchedDepIso = isoOffsetMinutes(FINAL_NIGHT_MS, leg2SchedDepOffset);
    const actualDepartureIso = isoOffsetMinutes(FINAL_NIGHT_MS, actualDepartureOffset);

    const trip: Trip = {
      schemaVersion: 2,
      tripId,
      createdAt: isoOffsetMinutes(FINAL_NIGHT_MS, 0),
      expiresAt: Math.floor(FINAL_NIGHT_MS / 1000) + 86_400,
      contact: { email: null, telegramChatId: null },
      personFactor,
      legs: [
        {
          trainNumber: `BF1${String(i + 1).padStart(3, "0")}`,
          startDate: "2026-12-23",
          runId: `BF1${String(i + 1).padStart(3, "0")}#2026-12-23`,
          fromStation: "BF_ORG",
          toStation: "BF_CHG",
          coach: null,
        },
        {
          trainNumber: `BF2${String(i + 1).padStart(3, "0")}`,
          startDate: "2026-12-23",
          runId: `BF2${String(i + 1).padStart(3, "0")}#2026-12-23`,
          fromStation: "BF_CHG",
          toStation: "BF_DST",
          coach: null,
        },
      ],
      reference: {
        fetchedAt: isoOffsetMinutes(FINAL_NIGHT_MS, 0),
        delayProfiles: {},
        connections: [
          {
            station: "BF_CHG",
            arriving: null,
            departing: null,
            alternatives: [
              {
                trainNumber: `BF_ALT_${i + 1}`,
                scheduledDeparture: isoOffsetMinutes(FINAL_NIGHT_MS, leg2SchedDepOffset + 80),
                scheduledArrival: isoOffsetMinutes(FINAL_NIGHT_MS, leg2SchedDepOffset + 260),
              },
            ],
            platformCount: rng() < 0.5 ? 6 : null,
          },
        ],
      },
      verdict: null,
      alertState: null,
      pushCount: 0,
    };

    const ticks: BacktestTick[] = [];
    const tickLeadOffsets = [-115, -95, -75, -55, -40, -25, -10];
    let lastLiveDelay = initialLeg1Delay;
    let lastObservedOffset = leg2SchedDepOffset + (tickLeadOffsets[0] ?? -115) - 2;

    for (let tIdx = 0; tIdx < tickLeadOffsets.length; tIdx += 1) {
      const lead = tickLeadOffsets[tIdx] ?? -10;
      const tickOffset = leg2SchedDepOffset + lead;
      if (tickOffset >= actualDepartureOffset) continue;

      const progress = tIdx / (tickLeadOffsets.length - 1);
      const currentTrueDelay = Math.round(
        initialLeg1Delay + (finalLeg1Delay - initialLeg1Delay) * progress,
      );

      let source: TrainRunUpdated["source"] = "live";
      let reportedDelay = currentTrueDelay;
      let observedOffset = tickOffset - 2;

      if (hasOutage && tIdx >= 1 && tIdx <= 4) {
        if (tIdx === phoneAtTick) {
          source = "phone";
          reportedDelay = currentTrueDelay;
          observedOffset = tickOffset - 1;
          lastLiveDelay = reportedDelay;
          lastObservedOffset = observedOffset;
        } else {
          source = "stale";
          reportedDelay = lastLiveDelay;
          observedOffset = lastObservedOffset;
        }
      } else {
        lastLiveDelay = currentTrueDelay;
        lastObservedOffset = observedOffset;
      }

      const nowIso = isoOffsetMinutes(FINAL_NIGHT_MS, tickOffset);
      ticks.push({
        nowIso,
        freshReport: source === "live" || source === "phone",
        leg1Update: {
          schemaVersion: 2,
          runId: trip.legs[0].runId,
          trainNumber: trip.legs[0].trainNumber,
          startDate: trip.legs[0].startDate,
          now: nowIso,
          source,
          observedAt: isoOffsetMinutes(FINAL_NIGHT_MS, observedOffset),
          delayMinutes: reportedDelay,
          lastStation: { code: "BF_UP", sequence: 10 + tIdx * 2 },
          stops: [
            {
              code: "BF_CHG",
              sequence: 30,
              scheduledArrival: leg1SchedArrIso,
              scheduledDeparture: isoOffsetMinutes(FINAL_NIGHT_MS, leg1SchedArrOffset + 10),
              actualArrival: null,
              actualDeparture: null,
              platform: null,
            },
          ],
          exceptions: [],
          error:
            source === "stale"
              ? { code: "SERVICE_UNAVAILABLE", httpStatus: 503, consecutiveFailures: tIdx }
              : null,
        },
        leg2Update: {
          schemaVersion: 2,
          runId: trip.legs[1].runId,
          trainNumber: trip.legs[1].trainNumber,
          startDate: trip.legs[1].startDate,
          now: nowIso,
          source: "live",
          observedAt: isoOffsetMinutes(FINAL_NIGHT_MS, tickOffset - 3),
          delayMinutes: Math.round(trueLeg2Delay * Math.min(1, progress + 0.3)),
          lastStation: { code: "BF_UP2", sequence: 5 + tIdx },
          stops: [
            {
              code: "BF_CHG",
              sequence: 12,
              scheduledArrival: isoOffsetMinutes(FINAL_NIGHT_MS, leg2SchedDepOffset - 10),
              scheduledDeparture: leg2SchedDepIso,
              actualArrival: null,
              actualDeparture: null,
              platform: null,
            },
          ],
          exceptions: [],
          error: null,
        },
      });
    }

    trips.push({ trip, actualMissed, actualDepartureIso, scenarioTag, ticks });
  }

  return trips;
}
