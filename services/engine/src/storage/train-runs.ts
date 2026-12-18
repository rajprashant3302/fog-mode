/**
 * The TrainRuns table, read-only. Ingest owns it; the key layout is in infra/shared/template.yaml.
 *
 *   pk=RUN#<runId>  sk=STATE            latest state of the run
 *   pk=RUN#<runId>  sk=WATCH#<tripId>   one per trip watching the run
 */
import { type DynamoDBDocumentClient, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";

export class TrainRunsReader {
  constructor(
    private readonly tableName: string,
    private readonly db: DynamoDBDocumentClient,
  ) {}

  /** Trips affected by an update to this run. */
  async watcherTripIds(runId: string): Promise<string[]> {
    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "pk = :pk AND begins_with(sk, :watch)",
        ExpressionAttributeValues: { ":pk": `RUN#${runId}`, ":watch": "WATCH#" },
        ProjectionExpression: "tripId",
      }),
    );
    return (response.Items ?? []).map((item) => String(item.tripId));
  }

  /** The run's latest state, for evaluating a trip on a TripTick. */
  async getState(runId: string): Promise<Record<string, unknown> | undefined> {
    const response = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: `RUN#${runId}`, sk: "STATE" } }),
    );
    return response.Item;
  }
}
