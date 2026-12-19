/**
 * The Trips table, from the engine's side.
 *
 * The engine reads whole trips but writes only ENGINE_OWNED_TRIP_FIELDS: verdict, alertState and
 * pushCount (contracts/data/trip.schema.json). IAM enforces this too (the risk engine's policy in
 * infra/terraform/modules/engine), so writing any other field fails in AWS even if tests pass.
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
  /** The alertState read with the trip (null before the first verdict). */
  expectedAlertState: AlertState | null;
  /** The verdict's updatedAt read with the trip (null before the first verdict). */
  expectedUpdatedAt: string | null;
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
   * Save the verdict only if the trip is exactly as it was read: same pushCount, state and verdict
   * time. Resolves false otherwise, and the caller reads the trip again. So two evaluations of one
   * trip running at once never overwrite each other, a late retry never replaces a newer verdict,
   * and a retried event never pushes twice.
   */
  async writeVerdict(tripId: string, write: VerdictWrite): Promise<boolean> {
    const conditions = ["attribute_exists(tripId)", "pushCount = :expectedCount"];
    const values: Record<string, unknown> = {
      ":verdict": write.verdict,
      ":state": write.alertState,
      ":count": write.pushCount,
      ":expectedCount": write.expectedPushCount,
    };
    if (write.expectedAlertState === null || write.expectedUpdatedAt === null) {
      values[":null"] = "NULL";
    }
    if (write.expectedAlertState === null) {
      conditions.push("attribute_type(alertState, :null)");
    } else {
      conditions.push("alertState = :expectedState");
      values[":expectedState"] = write.expectedAlertState;
    }
    if (write.expectedUpdatedAt === null) {
      conditions.push("attribute_type(verdict, :null)");
    } else {
      conditions.push("verdict.updatedAt = :expectedUpdatedAt");
      values[":expectedUpdatedAt"] = write.expectedUpdatedAt;
    }

    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { tripId },
          UpdateExpression: "SET verdict = :verdict, alertState = :state, pushCount = :count",
          ConditionExpression: conditions.join(" AND "),
          ExpressionAttributeValues: values,
        }),
      );
      return true;
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return false;
      throw error;
    }
  }
}
