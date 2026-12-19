import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type { TrainRunUpdated, TripTick } from "@fogmode/contracts";
import { assertMatchesContract } from "@fogmode/contracts/testing";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { EventPublisher } from "../../src/events/publisher";
import { pollDueRuns } from "../../src/runs/poll";
import { parseReplayRequest, replay } from "../../src/runs/replay";
import { newRunState } from "../../src/runs/state";
import { tickOpenRiskTrips } from "../../src/runs/tick";
import { RecordingsStore, recordingKey } from "../../src/storage/recordings";
import { CIRCUIT_PK, TrainRunsRepository } from "../../src/storage/train-runs";
import { TripsRepository } from "../../src/storage/trips";
import { fail, fakeRailRadar, liveData, noSleep, ok } from "../fixtures/railradar";

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const eventBridge = mockClient(EventBridgeClient);

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const runs = new TrainRunsRepository("runs", db);
const trips = new TripsRepository("trips", db);
const recordings = new RecordingsStore("bucket", new S3Client({}));
const publisher = new EventPublisher("bus", new EventBridgeClient({}));

const NOW = new Date("2026-12-18T14:30:00Z"); // 20:00 IST
const RUN_ID = "12001#2026-12-18";
const state = {
  ...newRunState("12001", "2026-12-18", 1_800_000_000),
  pollStatus: "ACTIVE" as const,
  focusTimes: ["2026-12-18T23:00:00+05:30"],
};
const live = liveData({
  trainNumber: "12001",
  startDate: "2026-12-18",
  lastUpdatedAt: "2026-12-18T19:58:00+05:30",
  delayMinutes: 9,
  stops: [
    { code: "AAA", seq: 1, dep: "2026-12-18T18:00:00+05:30" },
    { code: "CHG", seq: 2, arr: "2026-12-18T23:00:00+05:30" },
  ],
});

function sentDetails<T>(detailType: string): T[] {
  return eventBridge
    .commandCalls(PutEventsCommand)
    .flatMap((call) => call.args[0].input.Entries ?? [])
    .filter((entry) => entry.DetailType === detailType)
    .map((entry) => JSON.parse(entry.Detail ?? "{}") as T);
}

beforeEach(() => {
  ddb.reset();
  s3.reset();
  eventBridge.reset();
  eventBridge.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [] });
  s3.on(PutObjectCommand).resolves({});
  ddb.on(QueryCommand).resolves({ Items: [{ pk: `RUN#${RUN_ID}`, sk: "STATE" }] });
  ddb.on(GetCommand).resolves({ Item: { ...state, pk: `RUN#${RUN_ID}`, sk: "STATE" } });
  ddb.on(GetCommand, { Key: { pk: CIRCUIT_PK, sk: "STATE" } }).resolves({});
  ddb.on(UpdateCommand).resolves({});
  ddb.on(PutCommand).resolves({});
});

const pollDeps = (responses: Record<string, () => Response>) => {
  const { client, calls } = fakeRailRadar(responses);
  return {
    calls,
    deps: {
      runs,
      recordings,
      publisher,
      railRadar: async () => client,
      remainingMs: () => 60_000,
      retry: noSleep,
    },
  };
};

describe("pollDueRuns", () => {
  it("records the response, saves the state and emits a live event", async () => {
    const { deps } = pollDeps({ "/trains/12001/live?date=2026-12-18": () => ok(live) });
    const summary = await pollDueRuns(deps, NOW);

    expect(summary).toMatchObject({ due: 1, polled: 1, failed: 0 });
    const [event] = sentDetails<TrainRunUpdated>("TrainRunUpdated");
    assertMatchesContract(event, "train-run-updated");
    expect(event).toMatchObject({ runId: RUN_ID, source: "live", delayMinutes: 9 });

    const update = ddb.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(Object.values(update?.ExpressionAttributeNames ?? {})).toEqual(
      expect.arrayContaining(["observedAt", "lastUpdate", "nextPollAt"]),
    );
    expect(Object.values(update?.ExpressionAttributeNames ?? {})).not.toContain("pollStatus");
    expect(s3.commandCalls(PutObjectCommand)[0]?.args[0].input.Key).toMatch(
      /^raw\/12001\/2026-12-18\//,
    );
  });

  it("still tells the engine when RailRadar is down, and counts towards the breaker", async () => {
    const { calls, deps } = pollDeps({
      "/trains/12001/live?date=2026-12-18": () => fail(503, "SERVICE_UNAVAILABLE"),
    });
    const summary = await pollDueRuns(deps, NOW);

    expect(summary).toMatchObject({ polled: 0, failed: 1 });
    expect(calls).toHaveLength(4); // one call and three retries
    const [event] = sentDetails<TrainRunUpdated>("TrainRunUpdated");
    expect(event).toMatchObject({
      source: "schedule",
      error: { code: "SERVICE_UNAVAILABLE", consecutiveFailures: 1 },
    });
    const circuit = ddb
      .commandCalls(PutCommand)
      .find((c) => c.args[0].input.Item?.pk === CIRCUIT_PK);
    expect(circuit?.args[0].input.Item).toMatchObject({ state: "CLOSED", consecutiveFailures: 1 });
  });

  it("skips the call while the circuit is open", async () => {
    ddb.on(GetCommand, { Key: { pk: CIRCUIT_PK, sk: "STATE" } }).resolves({
      Item: { state: "OPEN", consecutiveFailures: 5, openedAt: NOW.toISOString() },
    });
    const { calls, deps } = pollDeps({});
    const summary = await pollDueRuns(deps, NOW);

    expect(calls).toEqual([]);
    expect(summary.skipped).toBe(1);
    expect(sentDetails<TrainRunUpdated>("TrainRunUpdated")[0]?.error?.code).toBe("CIRCUIT_OPEN");
  });

  /** The poll's own update, then (when it stops) the conditional REMOVE of pollStatus. */
  const stopUpdate = () =>
    ddb
      .commandCalls(UpdateCommand)
      .map((call) => call.args[0].input)
      .find((input) => input.UpdateExpression?.includes("REMOVE"));

  it("stops polling a run once its connection is long decided", async () => {
    const { deps } = pollDeps({ "/trains/12001/live?date=2026-12-18": () => ok(live) });
    const summary = await pollDueRuns(deps, new Date("2026-12-19T00:00:00Z"));
    const update = stopUpdate();
    expect(Object.values(update?.ExpressionAttributeNames ?? {})).toContain("pollStatus");
    // Only if no trip started watching since the run was read.
    expect(update?.ConditionExpression).toContain("#version");
    expect(summary.stopped).toBe(1);
  });

  it("keeps polling when a trip started watching during the call", async () => {
    ddb.on(UpdateCommand).callsFake(async (input: { UpdateExpression?: string }) => {
      if (input.UpdateExpression?.includes("REMOVE")) {
        throw new ConditionalCheckFailedException({ message: "changed", $metadata: {} });
      }
      return {};
    });
    const { deps } = pollDeps({ "/trains/12001/live?date=2026-12-18": () => ok(live) });
    const summary = await pollDueRuns(deps, new Date("2026-12-19T00:00:00Z"));
    expect(summary.stopped).toBe(0);
  });

  const nextPollOf = () => {
    const update = ddb.commandCalls(UpdateCommand)[0]?.args[0].input;
    const names = update?.ExpressionAttributeNames ?? {};
    const key = Object.keys(names).find((name) => names[name] === "nextPollAt");
    return {
      stopped: stopUpdate() !== undefined,
      nextPollAt: key ? update?.ExpressionAttributeValues?.[key.replace("#", ":")] : undefined,
    };
  };

  it("keeps polling a middle train until the change it arrives at is decided", async () => {
    // It left the first change at 21:00 and reaches the second at 03:00.
    ddb.on(GetCommand, { Key: { pk: `RUN#${RUN_ID}`, sk: "STATE" } }).resolves({
      Item: {
        ...state,
        focusTimes: ["2026-12-18T21:00:00+05:30", "2026-12-19T03:00:00+05:30"],
        pk: `RUN#${RUN_ID}`,
        sk: "STATE",
      },
    });
    const { deps } = pollDeps({ "/trains/12001/live?date=2026-12-18": () => ok(live) });
    await pollDueRuns(deps, new Date("2026-12-18T23:30:00+05:30"));
    expect(nextPollOf()).toEqual({ stopped: false, nextPollAt: "2026-12-18T23:50:00+05:30" });

    ddb.resetHistory();
    await pollDueRuns(deps, new Date("2026-12-19T04:45:00+05:30"));
    expect(nextPollOf()).toEqual({ stopped: true, nextPollAt: undefined });
  });

  it("still reads a run saved with a single focusAt", async () => {
    const { focusTimes: _, ...withoutFocusTimes } = state;
    ddb.on(GetCommand, { Key: { pk: `RUN#${RUN_ID}`, sk: "STATE" } }).resolves({
      Item: {
        ...withoutFocusTimes,
        focusAt: "2026-12-18T23:00:00+05:30",
        pk: `RUN#${RUN_ID}`,
        sk: "STATE",
      },
    });
    const { deps } = pollDeps({ "/trains/12001/live?date=2026-12-18": () => ok(live) });
    await pollDueRuns(deps, NOW);
    // Three hours (and the 9 minutes' delay) to go: every 20 minutes.
    expect(nextPollOf()).toEqual({ stopped: false, nextPollAt: "2026-12-18T20:20:00+05:30" });

    ddb.resetHistory();
    await pollDueRuns(deps, new Date("2026-12-19T00:00:00Z"));
    expect(nextPollOf()).toEqual({ stopped: true, nextPollAt: undefined });
  });
});

describe("tickOpenRiskTrips", () => {
  it("ticks only trips that still have a polled run", async () => {
    ddb.on(ScanCommand).resolves({
      Items: [
        { tripId: "live-trip", legs: [{ runId: "A#2026-12-18" }, { runId: "B#2026-12-18" }] },
        { tripId: "done-trip", legs: [{ runId: "C#2026-12-17" }, { runId: "D#2026-12-17" }] },
      ],
    });
    ddb.on(BatchGetCommand).resolves({
      Responses: {
        runs: [{ pk: "RUN#B#2026-12-18", pollStatus: "ACTIVE" }, { pk: "RUN#C#2026-12-17" }],
      },
    });

    const result = await tickOpenRiskTrips({ trips, runs, publisher }, NOW);
    expect(result).toEqual({ ticked: 1, skipped: 1 });
    const ticks = sentDetails<TripTick>("TripTick");
    expect(ticks.map((t) => t.tripId)).toEqual(["live-trip"]);
    assertMatchesContract(ticks[0], "trip-tick");
  });
});

describe("replay", () => {
  const at = (iso: string) => new Date(iso);
  const recordingsOf = [
    { at: at("2026-12-18T20:00:00+05:30"), body: { success: true, data: live } },
    { at: at("2026-12-18T20:03:00+05:30"), body: { success: true, data: live } },
  ];

  beforeEach(() => {
    ddb
      .on(GetCommand)
      .resolves({ Item: { ...state, pollStatus: undefined, pk: `RUN#${RUN_ID}`, sk: "STATE" } });
    ddb.on(QueryCommand).resolves({ Items: [{ tripId: "trip-1" }] });
    s3.on(ListObjectsV2Command).resolves({
      Contents: recordingsOf.map((r) => ({ Key: recordingKey("12001", "2026-12-18", r.at) })),
    });
    for (const r of recordingsOf) {
      s3.on(GetObjectCommand, { Key: recordingKey("12001", "2026-12-18", r.at) }).resolves({
        Body: { transformToString: async () => JSON.stringify(r.body) } as never,
      });
    }
  });

  it("replays with the simulated clock, ticking every minute, with an outage", async () => {
    const request = parseReplayRequest({
      runs: [{ trainNumber: "12001", startDate: "2026-12-18" }],
      speed: 600,
      fault: {
        apiDownFrom: "2026-12-18T20:02:00+05:30",
        apiDownUntil: "2026-12-18T20:10:00+05:30",
      },
    });
    const result = await replay(
      { runs, trips, recordings, publisher, remainingMs: () => 60_000, sleep: async () => {} },
      request,
    );

    expect(result).toMatchObject({ emitted: 2, ticks: 4, finished: true });
    const events = sentDetails<TrainRunUpdated>("TrainRunUpdated");
    expect(events.map((e) => [e.now, e.source, e.error?.code ?? null])).toEqual([
      ["2026-12-18T20:00:00+05:30", "live", null],
      ["2026-12-18T20:03:00+05:30", "stale", "SERVICE_UNAVAILABLE"],
    ]);
    // Each tick is dated at the start of its minute, never after that minute's reports.
    expect(sentDetails<TripTick>("TripTick").map((t) => t.now)).toEqual([
      "2026-12-18T20:00:00+05:30",
      "2026-12-18T20:01:00+05:30",
      "2026-12-18T20:02:00+05:30",
      "2026-12-18T20:03:00+05:30",
    ]);
    // Played from the start, the trip's old verdict is cleared so the night can replace it.
    const restart = ddb
      .commandCalls(UpdateCommand)
      .find((call) => call.args[0].input.Key?.tripId === "trip-1")?.args[0].input;
    expect(restart?.UpdateExpression).toBe(
      "SET verdict = :none, alertState = :none, pushCount = :zero",
    );
  });

  it("keeps the trips' verdicts when resuming from part-way", async () => {
    await replay(
      { runs, trips, recordings, publisher, remainingMs: () => 60_000, sleep: async () => {} },
      parseReplayRequest({
        runs: [{ trainNumber: "12001", startDate: "2026-12-18" }],
        from: "2026-12-18T20:02:00+05:30",
      }),
    );
    const restarts = ddb
      .commandCalls(UpdateCommand)
      .filter((call) => call.args[0].input.Key?.tripId !== undefined);
    expect(restarts).toEqual([]);
  });

  it("refuses runs the poller is polling live", async () => {
    ddb.on(GetCommand).resolves({ Item: { ...state, pk: `RUN#${RUN_ID}`, sk: "STATE" } });
    const result = await replay(
      { runs, trips, recordings, publisher, remainingMs: () => 60_000, sleep: async () => {} },
      parseReplayRequest({ runs: [{ trainNumber: "12001", startDate: "2026-12-18" }] }),
    );
    expect(result).toMatchObject({ emitted: 0, skippedRuns: [RUN_ID] });
  });

  it("rejects a malformed request", () => {
    expect(() => parseReplayRequest({ runs: [] })).toThrow(/runs/);
  });
});
