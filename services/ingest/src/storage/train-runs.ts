/**
 * The TrainRuns table: one train run's latest state, and which trips watch it.
 *
 *   pk=RUN#<runId>         sk=STATE           last good data, consecutiveFailures, nextPollAt,
 *                                             pollStatus (ACTIVE while any trip watches it)
 *   pk=RUN#<runId>         sk=WATCH#<tripId>  one per trip that watches the run
 *   pk=CIRCUIT#railradar   sk=STATE           the RailRadar circuit breaker
 *
 * The due-polls index (pollStatus, nextPollAt) lists only ACTIVE runs, so the poller finds due
 * runs with one query. The engine reads this table too, but never writes to it.
 */
import {
  DeleteCommand,
  type DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import { toIstIso } from "../lib/clock";

export const STATE_SK = "STATE";
export const CIRCUIT_PK = "CIRCUIT#railradar";
export const DUE_POLLS_INDEX = "due-polls";
export const ACTIVE = "ACTIVE";

export const runPk = (runId: string) => `RUN#${runId}`;
export const watchSk = (tripId: string) => `WATCH#${tripId}`;
/** The run key used everywhere: <trainNumber>#<startDate>. */
export const runIdFor = (trainNumber: string, startDate: string) => `${trainNumber}#${startDate}`;

export type RunState = Record<string, unknown>;

export class TrainRunsRepository {
  constructor(
    private readonly tableName: string,
    private readonly db: DynamoDBDocumentClient,
  ) {}

  /** Runs whose nextPollAt has passed, oldest first. */
  async dueRunIds(now: Date): Promise<string[]> {
    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: DUE_POLLS_INDEX,
        KeyConditionExpression: "pollStatus = :active AND nextPollAt <= :now",
        ExpressionAttributeValues: { ":active": ACTIVE, ":now": toIstIso(now) },
      }),
    );
    // TODO(mrinal): follow LastEvaluatedKey if a night ever has more than 1 MB of due runs.
    return (response.Items ?? []).map((item) => String(item.pk).replace(/^RUN#/, ""));
  }

  async getState(runId: string): Promise<RunState | undefined> {
    const response = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: runPk(runId), sk: STATE_SK } }),
    );
    return response.Item;
  }

  async putState(runId: string, state: RunState): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.tableName,
        Item: { ...state, pk: runPk(runId), sk: STATE_SK },
      }),
    );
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

  async watcherTripIds(runId: string): Promise<string[]> {
    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "pk = :pk AND begins_with(sk, :watch)",
        ExpressionAttributeValues: { ":pk": runPk(runId), ":watch": "WATCH#" },
        ProjectionExpression: "tripId",
      }),
    );
    return (response.Items ?? []).map((item) => String(item.tripId));
  }
}
