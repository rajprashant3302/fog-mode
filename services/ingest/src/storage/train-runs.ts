/**
 * The TrainRuns table: one train run's latest state, and which trips watch it.
 *
 *   pk=RUN#<runId>         sk=STATE           RunState (runs/state.ts)
 *   pk=RUN#<runId>         sk=WATCH#<tripId>  one per trip that watches the run
 *   pk=CIRCUIT#railradar   sk=STATE           the RailRadar circuit breaker
 *
 * The due-polls index (pollStatus, nextPollAt) lists only ACTIVE runs, so the poller finds due
 * runs with one query. Writers update only the fields they change (updateState), so the poller
 * and the trips API never overwrite each other. The engine reads this table but never writes.
 */
import {
  BatchGetCommand,
  type BatchGetCommandOutput,
  DeleteCommand,
  type DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { toIstIso } from "../lib/clock";
import { type CircuitSnapshot, CLOSED_CIRCUIT } from "../resilience/circuit-breaker";
import { mergeFocusTimes, type RunState } from "../runs/state";

export const STATE_SK = "STATE";
export const CIRCUIT_PK = "CIRCUIT#railradar";
export const DUE_POLLS_INDEX = "due-polls";
export const ACTIVE = "ACTIVE";

export const runPk = (runId: string) => `RUN#${runId}`;
export const watchSk = (tripId: string) => `WATCH#${tripId}`;
/** The run key used everywhere: <trainNumber>#<startDate>. */
export const runIdFor = (trainNumber: string, startDate: string) => `${trainNumber}#${startDate}`;

const BATCH_GET_LIMIT = 100;

/**
 * STATE items written before trips could have several changes hold one focusAt, not
 * focusTimes. getState reads either as a list, and the next write of focusTimes removes it.
 */
const LEGACY_FOCUS_AT = "focusAt";

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : typeof value === "string"
      ? [value]
      : [];

export class TrainRunsRepository {
  constructor(
    private readonly tableName: string,
    private readonly db: DynamoDBDocumentClient,
  ) {}

  /** Runs whose nextPollAt has passed, oldest first. */
  async dueRunIds(now: Date, limit = 50): Promise<string[]> {
    const runIds: string[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const response = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          IndexName: DUE_POLLS_INDEX,
          KeyConditionExpression: "pollStatus = :active AND nextPollAt <= :now",
          ExpressionAttributeValues: { ":active": ACTIVE, ":now": toIstIso(now) },
          ExclusiveStartKey: startKey,
          Limit: limit,
        }),
      );
      for (const item of response.Items ?? []) runIds.push(String(item.pk).replace(/^RUN#/, ""));
      startKey = response.LastEvaluatedKey;
    } while (startKey && runIds.length < limit);
    return runIds.slice(0, limit);
  }

  async getState(runId: string): Promise<RunState | undefined> {
    const response = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: runPk(runId), sk: STATE_SK } }),
    );
    if (!response.Item) return undefined;
    const { pk: _, sk: __, [LEGACY_FOCUS_AT]: focusAt, focusTimes, ...state } = response.Item;
    return {
      ...state,
      focusTimes: mergeFocusTimes(strings(focusTimes), strings(focusAt)),
    } as RunState;
  }

  /** Create or replace the whole STATE item. Use updateState for an existing run. */
  async putState(state: RunState): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.tableName,
        Item: { ...state, pk: runPk(state.runId), sk: STATE_SK },
      }),
    );
  }

  /** Set some fields of an existing STATE item and remove others. */
  async updateState(
    runId: string,
    changes: Partial<RunState>,
    remove: readonly (keyof RunState)[] = [],
  ): Promise<void> {
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};
    const sets: string[] = [];
    const removes: string[] = [];
    Object.entries(changes).forEach(([field, value], i) => {
      if (value === undefined || field === "runId") return;
      names[`#s${i}`] = field;
      values[`:s${i}`] = value;
      sets.push(`#s${i} = :s${i}`);
    });
    const removing = changes.focusTimes === undefined ? remove : [...remove, LEGACY_FOCUS_AT];
    removing.forEach((field, i) => {
      names[`#r${i}`] = field;
      removes.push(`#r${i}`);
    });
    if (sets.length === 0 && removes.length === 0) return;

    await this.db.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { pk: runPk(runId), sk: STATE_SK },
        UpdateExpression: [
          sets.length ? `SET ${sets.join(", ")}` : "",
          removes.length ? `REMOVE ${removes.join(", ")}` : "",
        ].join(" "),
        ConditionExpression: "attribute_exists(pk)",
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: sets.length ? values : undefined,
      }),
    );
  }

  /** Which of these runs are still being polled. */
  async activeRunIds(runIds: readonly string[]): Promise<Set<string>> {
    const active = new Set<string>();
    const unique = [...new Set(runIds)];
    for (let start = 0; start < unique.length; start += BATCH_GET_LIMIT) {
      let keys: Record<string, unknown>[] | undefined = unique
        .slice(start, start + BATCH_GET_LIMIT)
        .map((runId) => ({ pk: runPk(runId), sk: STATE_SK }));
      for (let attempt = 0; keys?.length && attempt < 3; attempt += 1) {
        const response: BatchGetCommandOutput = await this.db.send(
          new BatchGetCommand({
            RequestItems: {
              [this.tableName]: { Keys: keys, ProjectionExpression: "pk, pollStatus" },
            },
          }),
        );
        for (const item of response.Responses?.[this.tableName] ?? []) {
          if (item.pollStatus === ACTIVE) active.add(String(item.pk).replace(/^RUN#/, ""));
        }
        keys = response.UnprocessedKeys?.[this.tableName]?.Keys;
      }
    }
    return active;
  }

  async addWatch(runId: string, tripId: string, expiresAt: number): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.tableName,
        Item: { pk: runPk(runId), sk: watchSk(tripId), tripId, expiresAt },
      }),
    );
  }

  async removeWatch(runId: string, tripId: string): Promise<void> {
    await this.db.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { pk: runPk(runId), sk: watchSk(tripId) },
      }),
    );
  }

  /** Strongly consistent, so a watch removed a moment ago is never counted. */
  async watcherTripIds(runId: string): Promise<string[]> {
    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        ConsistentRead: true,
        KeyConditionExpression: "pk = :pk AND begins_with(sk, :watch)",
        ExpressionAttributeValues: { ":pk": runPk(runId), ":watch": "WATCH#" },
        ProjectionExpression: "tripId",
      }),
    );
    return (response.Items ?? []).map((item) => String(item.tripId));
  }

  async getCircuit(): Promise<CircuitSnapshot> {
    const response = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: CIRCUIT_PK, sk: STATE_SK } }),
    );
    const item = response.Item;
    return item
      ? {
          state: item.state as CircuitSnapshot["state"],
          consecutiveFailures: Number(item.consecutiveFailures ?? 0),
          openedAt: (item.openedAt as string | null) ?? null,
        }
      : { ...CLOSED_CIRCUIT };
  }

  async putCircuit(snapshot: CircuitSnapshot): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.tableName,
        Item: { ...snapshot, pk: CIRCUIT_PK, sk: STATE_SK },
      }),
    );
  }
}
