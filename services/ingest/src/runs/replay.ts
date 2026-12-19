/**
 * Replay recorded runs through the bus with a simulated clock, optionally with an outage.
 *
 * The simulated clock moves a minute at a time. Each minute it re-applies the recordings made in
 * that minute, exactly as the poller did, then ticks the trips that watch the runs. Events carry
 * the simulated time in `now`, so the engine cannot tell a replay from a live night.
 */
import { DETAIL_TYPE, type TrainRunUpdated } from "@fogmode/contracts";
import { tripTick } from "../events/details";
import type { EventPublisher } from "../events/publisher";
import { addMinutes, isDate, parseIso, toIstIso } from "../lib/clock";
import { logger } from "../lib/observability";
import { RailRadarError } from "../railradar/errors";
import { toLiveSnapshot } from "../railradar/mappers";
import type { RecordingsStore } from "../storage/recordings";
import { ACTIVE, runIdFor, type TrainRunsRepository } from "../storage/train-runs";
import type { TripsRepository } from "../storage/trips";
import {
  applyPoll,
  newRunState,
  type PollOutcome,
  pollFields,
  type RunState,
  toTrainRunUpdated,
} from "./state";

export const MAX_RUNS = 10;
export const RESERVED_MS = 10_000;

export interface ReplayRequest {
  runs: { trainNumber: string; startDate: string }[];
  /** Simulated seconds per real second, such as 60. */
  speed: number;
  from?: string;
  until?: string;
  /** Pretend RailRadar was down in this window: polls fail with SERVICE_UNAVAILABLE. */
  fault?: { apiDownFrom: string; apiDownUntil: string };
  /** Emit TripTick every simulated minute. Default true. */
  ticks?: boolean;
}

export interface ReplayResult {
  emitted: number;
  ticks: number;
  /** Runs left out because the poller is polling them live. */
  skippedRuns: string[];
  finished: boolean;
  /** Pass as `from` to continue a replay that hit the Lambda timeout. */
  resumeFrom: string | null;
}

export interface ReplayDeps {
  runs: TrainRunsRepository;
  trips: Pick<TripsRepository, "restartVerdict">;
  recordings: RecordingsStore;
  publisher: EventPublisher;
  remainingMs: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface Entry {
  runId: string;
  fetchedAt: Date;
  payload: Record<string, unknown>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function parseReplayRequest(input: unknown): ReplayRequest {
  const request = (input ?? {}) as Partial<ReplayRequest>;
  const fail = (message: string): never => {
    throw new Error(`Invalid replay request: ${message}`);
  };
  if (!Array.isArray(request.runs) || request.runs.length === 0 || request.runs.length > MAX_RUNS) {
    fail(`runs must list 1 to ${MAX_RUNS} runs`);
  }
  for (const run of request.runs ?? []) {
    if (typeof run?.trainNumber !== "string" || !isDate(String(run?.startDate))) {
      fail("each run needs trainNumber and startDate (YYYY-MM-DD)");
    }
  }
  const speed = request.speed ?? 60;
  if (typeof speed !== "number" || speed < 1 || speed > 3600) fail("speed must be 1 to 3600");
  for (const time of [
    request.from,
    request.until,
    request.fault?.apiDownFrom,
    request.fault?.apiDownUntil,
  ]) {
    if (time !== undefined) parseIso(time);
  }
  return { ...(request as ReplayRequest), speed };
}

function outcomeOf(entry: Entry, fault: ReplayRequest["fault"]): PollOutcome {
  if (
    fault &&
    entry.fetchedAt >= parseIso(fault.apiDownFrom) &&
    entry.fetchedAt < parseIso(fault.apiDownUntil)
  ) {
    return { kind: "failed", error: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 } };
  }
  const error = entry.payload.error as { code?: unknown; httpStatus?: unknown } | undefined;
  if (error) {
    return {
      kind: "failed",
      error: {
        code: String(error.code ?? "UNKNOWN"),
        httpStatus: typeof error.httpStatus === "number" ? error.httpStatus : null,
      },
    };
  }
  try {
    return { kind: "ok", snapshot: toLiveSnapshot(entry.payload) };
  } catch (caught) {
    if (!(caught instanceof RailRadarError)) throw caught;
    return { kind: "failed", error: { code: caught.code, httpStatus: caught.httpStatus } };
  }
}

export async function replay(deps: ReplayDeps, request: ReplayRequest): Promise<ReplayResult> {
  const sleep = deps.sleep ?? realSleep;
  const from = request.from ? parseIso(request.from) : null;
  const until = request.until ? parseIso(request.until) : null;
  const states = new Map<string, RunState>();
  const tripIds = new Set<string>();
  const skippedRuns: string[] = [];
  const timeline: Entry[] = [];

  for (const run of request.runs) {
    const runId = runIdFor(run.trainNumber, run.startDate);
    const stored = await deps.runs.getState(runId);
    if (stored?.pollStatus === ACTIVE) {
      logger.warn("Not replaying a run the poller is polling live", { runId });
      skippedRuns.push(runId);
      continue;
    }
    const expiresAt = stored?.expiresAt ?? Math.floor(Date.now() / 1000) + 2 * 86_400;
    const state = {
      ...newRunState(run.trainNumber, run.startDate, expiresAt),
      focusTimes: stored?.focusTimes ?? [],
    };
    if (!stored) await deps.runs.createState(state);
    states.set(runId, state);
    for (const tripId of await deps.runs.watcherTripIds(runId)) tripIds.add(tripId);

    for await (const recording of deps.recordings.readRun(run.trainNumber, run.startDate)) {
      if ((from && recording.fetchedAt < from) || (until && recording.fetchedAt > until)) continue;
      timeline.push({ runId, fetchedAt: recording.fetchedAt, payload: recording.payload });
    }
  }
  timeline.sort((a, b) => a.fetchedAt.getTime() - b.fetchedAt.getTime());

  const result: ReplayResult = {
    emitted: 0,
    ticks: 0,
    skippedRuns,
    finished: true,
    resumeFrom: null,
  };
  const first = timeline[0];
  const last = timeline.at(-1);
  if (!first || !last) return result;

  // Played from the start, the night replaces what each trip shows. A resume ("from") keeps the
  // verdict the first part wrote, so alerts already sent are not sent again.
  if (!request.from) {
    for (const tripId of tripIds) await deps.trips.restartVerdict(tripId);
  }

  let minute = new Date(Math.floor(first.fetchedAt.getTime() / 60_000) * 60_000);
  let next = 0;
  while (minute <= last.fetchedAt) {
    if (deps.remainingMs() < RESERVED_MS) {
      return { ...result, finished: false, resumeFrom: toIstIso(minute) };
    }
    const minuteEnd = addMinutes(minute, 1);
    const events: TrainRunUpdated[] = [];
    for (
      let entry = timeline[next];
      entry && entry.fetchedAt < minuteEnd;
      entry = timeline[++next]
    ) {
      const state = applyPoll(
        states.get(entry.runId) as RunState,
        outcomeOf(entry, request.fault),
        entry.fetchedAt,
      );
      const event = toTrainRunUpdated(state, entry.fetchedAt);
      states.set(entry.runId, state);
      await deps.runs.updateState(entry.runId, { ...pollFields(state), lastUpdate: event });
      events.push(event);
    }
    await deps.publisher.publish(DETAIL_TYPE.trainRunUpdated, events);
    result.emitted += events.length;

    if (request.ticks !== false && tripIds.size > 0) {
      // Ticked at the start of the minute: the engine drops an event older than the verdict, so
      // a tick dated later than this minute's reports could beat them there and drop them.
      await deps.publisher.publish(
        DETAIL_TYPE.tripTick,
        [...tripIds].map((tripId) => tripTick(tripId, minute)),
      );
      result.ticks += tripIds.size;
    }
    minute = minuteEnd;
    await sleep(60_000 / request.speed);
  }
  return result;
}
