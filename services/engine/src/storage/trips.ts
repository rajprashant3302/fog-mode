/**
 * The Trips table, from the engine's side.
 *
 * The engine reads whole trips but writes only ENGINE_OWNED_TRIP_FIELDS: verdict, alertState and
 * pushCount (contracts/data/trip.schema.json). IAM enforces this too (WriteVerdictFieldsOnly in
 * template.yaml), so writing any other field fails in AWS even if tests pass.
 */
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { type DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { AlertState, Trip, Verdict } from "@fogmode/contracts";

export interface VerdictWrite {
  verdict: Verdict;
  alertState: AlertState;
  pushCount: number;
  /** The pushCount read with the trip. The write fails if it has moved since. */
  expectedPushCount: number;
}

export class TripsStore {
  constructor(
    private readonly tableName: string,
    private readonly db: DynamoDBDocumentClient,
  ) {}

  async get(tripId: string): Promise<Trip | undefined> {
    const response = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: { tripId }, ConsistentRead: true }),
    );
    return response.Item as Trip | undefined;
  }

  /**
   * Save the verdict if nobody pushed in between. Resolves false if the condition failed.
   * The pushCount condition makes a retried event harmless: the retry finds the count already
   * moved and does not push again.
   */
  async writeVerdict(tripId: string, write: VerdictWrite): Promise<boolean> {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { tripId },
          UpdateExpression: "SET verdict = :verdict, alertState = :state, pushCount = :count",
          ConditionExpression: "attribute_exists(tripId) AND pushCount = :expected",
          ExpressionAttributeValues: {
            ":verdict": write.verdict,
            ":state": write.alertState,
            ":count": write.pushCount,
            ":expected": write.expectedPushCount,
          },
        }),
      );
      return true;
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return false;
      throw error;
    }
  }
}
