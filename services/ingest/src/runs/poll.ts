/**
 * One poller round: fetch every due run, record what came back, update its state, and tell the
 * engine. A run whose poll failed still gets a TrainRunUpdated (source "stale", error set), so
 * the engine always knows how old its data is.
 */
import { MetricUnit } from "@aws-lambda-powertools/metrics";
import { DETAIL_TYPE, type TrainRunUpdated } from "@fogmode/contracts";
import type { EventPublisher } from "../events/publisher";
import { logger, METRIC, metrics } from "../lib/observability";
import { type RailRadarClient, REQUEST_TIMEOUT_MS } from "../railradar/client";
import { RailRadarError } from "../railradar/errors";
import { toLiveSnapshot } from "../railradar/mappers";
import { CircuitBreaker } from "../resilience/circuit-breaker";
import { callWithRetry, type RetryOptions } from "../resilience/retry";
import type { RecordingsStore } from "../storage/recordings";
import type { TrainRunsRepository } from "../storage/train-runs";
import { planNextPoll } from "./schedule";
import { applyPoll, type PollOutcome, pollFields, type RunState, toTrainRunUpdated } from "./state";

/** RailRadar allows 30 calls a minute on the free plan; a retried run can use four. */
export const MAX_RUNS_PER_ROUND = 25;
/**
 * Leave this much of the Lambda's time to save state and publish. Calls and retries stop early
 * enough to keep it; runs not polled stay due for the next round.
 */
export const RESERVED_MS = 10_000;

export interface PollDeps {
  runs: TrainRunsRepository;
  recordings: RecordingsStore;
  publisher: EventPublisher;
  railRadar: () => Promise<RailRadarClient>;
  remainingMs: () => number;
  retry?: RetryOptions;
  clock?: () => Date;
}

export interface PollSummary {
  due: number;
  polled: number;
  failed: number;
  skipped: number;
  stopped: number;
}

export async function pollDueRuns(deps: PollDeps, now: Date): Promise<PollSummary> {
  const clock = deps.clock ?? (() => new Date());
  const runIds = await deps.runs.dueRunIds(now, MAX_RUNS_PER_ROUND);
  const summary: PollSummary = { due: runIds.length, polled: 0, failed: 0, skipped: 0, stopped: 0 };
  if (runIds.length === 0) return summary;

  const breaker = new CircuitBreaker(await deps.runs.getCircuit());
  const client = await deps.railRadar();
  const events: TrainRunUpdated[] = [];
  const retry: RetryOptions = { ...deps.retry, timeLeftMs: () => deps.remainingMs() - RESERVED_MS };
  // Whatever happens below, the engine hears about every run polled and the breaker is saved:
  // both are attempted even if the other fails, and the first error is rethrown after.
  let failure: { error: unknown } | undefined;
  try {
    await pollRuns();
  } catch (error) {
    failure = { error };
  }
  const settled = await Promise.allSettled([
    deps.runs.putCircuit(breaker.toJSON()),
    deps.publisher.publish(DETAIL_TYPE.trainRunUpdated, events),
  ]);
  for (const result of settled) {
    if (result.status === "rejected") failure ??= { error: result.reason };
  }
  if (failure) throw failure.error;
  return summary;

  async function pollRuns(): Promise<void> {
    let rateLimit: RailRadarError | null = null;

    for (const runId of runIds) {
      if (deps.remainingMs() - RESERVED_MS < REQUEST_TIMEOUT_MS) break;
      const state = await deps.runs.getState(runId);
      if (!state) continue;

      let outcome: PollOutcome;
      if (rateLimit || !breaker.allowsCall(now)) {
        // No call this round. Recorded too, so a replay shows the same gap.
        outcome = {
          kind: "failed",
          error: { code: rateLimit ? rateLimit.code : "CIRCUIT_OPEN", httpStatus: null },
          retryAfterSeconds: rateLimit?.retryAfterSeconds ?? null,
        };
        summary.skipped += 1;
        await record(deps, state, clock(), { error: { ...outcome.error, skipped: true } });
      } else {
        try {
          const body = await callWithRetry(
            () => client.getLive(state.trainNumber, state.startDate),
            retry,
          );
          await record(deps, state, clock(), body);
          outcome = { kind: "ok", snapshot: toLiveSnapshot(body) };
          breaker.recordSuccess();
          summary.polled += 1;
        } catch (error) {
          if (!(error instanceof RailRadarError)) throw error;
          await record(deps, state, clock(), {
            error: { code: error.code, httpStatus: error.httpStatus, message: error.message },
          });
          outcome = {
            kind: "failed",
            error: { code: error.code, httpStatus: error.httpStatus },
            retryAfterSeconds: error.retryAfterSeconds,
          };
          if (error.action === "retry" || error.action === "fatal") breaker.recordFailure(now);
          if (error.action === "back_off") rateLimit = error;
          metrics.addMetric(METRIC.railRadarFailures, MetricUnit.Count, 1);
          logger.warn("RailRadar poll failed", { runId, code: error.code, action: error.action });
          summary.failed += 1;
        }
      }

      const next = applyPoll(state, outcome, now);
      const event = toTrainRunUpdated(next, now);
      const plan = planNextPoll({
        now,
        focusTimes: next.focusTimes,
        delayMinutes: next.delayMinutes,
        runStatus: next.runStatus,
        // Any back-off answer counts, with or without RailRadar's error body (HTTP_429).
        rateLimited: outcome.kind === "failed" && rateLimit !== null,
        retryAfterSeconds: outcome.kind === "failed" ? outcome.retryAfterSeconds : null,
      });
      await deps.runs.updateState(runId, {
        ...pollFields(next),
        lastUpdate: event,
        ...(plan.stop ? {} : { nextPollAt: plan.nextPollAt }),
      });
      // A trip that started watching during the call bumps watchVersion: the stop then fails and
      // the run, still due, is polled again next round with its new focus times.
      if (plan.stop && (await deps.runs.stopPolling(runId, state.watchVersion))) {
        summary.stopped += 1;
      }
      events.push(event);
    }
  }
}

async function record(
  deps: PollDeps,
  state: RunState,
  fetchedAt: Date,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await deps.recordings.put(state.trainNumber, state.startDate, fetchedAt, payload);
  } catch (error) {
    // Losing a recording must never stop the engine from hearing about the run.
    logger.warn("Could not record a RailRadar response", { runId: state.runId, error });
  }
}
