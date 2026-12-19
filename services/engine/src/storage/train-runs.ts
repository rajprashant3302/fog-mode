/**
 * The TrainRuns table, read-only. Ingest owns it; the key layout is in infra/terraform/modules/foundation.
 *
 *   pk=RUN#<runId>  sk=STATE            latest state of the run
 *   pk=RUN#<runId>  sk=WATCH#<tripId>   one per trip watching the run
 */
import { type DynamoDBDocumentClient, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { TrainRunUpdated } from "@fogmode/contracts";

/**
 * Subset of ingest's RunState stored on the TrainRuns STATE item.
 * Kept local to engine for now; ask Mrinal to move this shape into @fogmode/contracts.
 */
export interface TrainRunStateRecord {
  runId: string;
  trainNumber: string;
  startDate: string;
  lastUpdate: TrainRunUpdated | null;
}

export class TrainRunsReader {
  constructor(
    private readonly tableName: string,
    private readonly db: DynamoDBDocumentClient,
  ) {}

  /**
   * Trips affected by an update to this run. Strongly consistent: a trip's watch is written just
   * before its first event is published, and an eventually consistent read could miss it.
   */
  async watcherTripIds(runId: string): Promise<string[]> {
    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        ConsistentRead: true,
        KeyConditionExpression: "pk = :pk AND begins_with(sk, :watch)",
        ExpressionAttributeValues: { ":pk": `RUN#${runId}`, ":watch": "WATCH#" },
        ProjectionExpression: "tripId",
      }),
    );
    return (response.Items ?? []).map((item) => String(item.tripId));
  }

  /** The run's latest state, for evaluating a trip on a TripTick. Null lastUpdate means no data yet. */
  async getState(runId: string): Promise<TrainRunStateRecord | undefined> {
    const response = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: `RUN#${runId}`, sk: "STATE" },
        ConsistentRead: true,
      }),
    );
    return response.Item as TrainRunStateRecord | undefined;
  }
}
