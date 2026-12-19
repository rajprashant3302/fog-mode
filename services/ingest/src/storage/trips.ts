/**
 * The Trips table, from ingest's side.
 *
 * Ingest creates and deletes trips and owns every field except verdict, alertState and
 * pushCount, which only the engine writes (contracts/data/trip.schema.json). Never overwrite a
 * whole item after creation: update the fields you own, so an engine write is never lost. The
 * one exception is restartVerdict, which the replayer uses to play a night from its start.
 *
 * The item also keeps ownerKeyHash (trips/owner-key.ts). Only getOwned returns it: get leaves it
 * out, so nothing that answers a reader can send it on by mistake.
 */
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  type DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type { Trip } from "@fogmode/contracts";

export const OPEN_RISK_STATES = ["WATCH", "AT_RISK", "LIKELY_MISSED"] as const;

export class TripAlreadyExistsError extends Error {
  override name = "TripAlreadyExistsError";
}

export class TripsRepository {
  constructor(
    private readonly tableName: string,
    private readonly db: DynamoDBDocumentClient,
  ) {}

  async create(trip: Trip, ownerKeyHash: string): Promise<void> {
    try {
      await this.db.send(
        new PutCommand({
          TableName: this.tableName,
          Item: { ...trip, ownerKeyHash },
          ConditionExpression: "attribute_not_exists(tripId)",
        }),
      );
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) {
        throw new TripAlreadyExistsError(trip.tripId);
      }
      throw error;
    }
  }

  async get(tripId: string): Promise<Trip | undefined> {
    return (await this.getOwned(tripId))?.trip;
  }

  /** The trip, and the hash of its owner key: null for a trip saved before owner keys. */
  async getOwned(tripId: string): Promise<OwnedTrip | undefined> {
    const response = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: { tripId }, ConsistentRead: true }),
    );
    if (!response.Item) return undefined;
    const { ownerKeyHash, ...trip } = response.Item as Trip;
    return { trip: trip as Trip, ownerKeyHash: ownerKeyHash ?? null };
  }

  /** Delete a trip. Resolves false if there was none. */
  async delete(tripId: string): Promise<boolean> {
    const response = await this.db.send(
      new DeleteCommand({ TableName: this.tableName, Key: { tripId }, ReturnValues: "ALL_OLD" }),
    );
    return response.Attributes !== undefined;
  }

  /**
   * Clear the engine's verdict so the trip is evaluated afresh. A replayed night carries the
   * recorded times, which are older than any verdict written since; the engine drops events older
   * than the verdict, so without this a replay never moves the page. Resolves false if no trip.
   */
  async restartVerdict(tripId: string): Promise<boolean> {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { tripId },
          UpdateExpression: "SET verdict = :none, alertState = :none, pushCount = :zero",
          ConditionExpression: "attribute_exists(tripId)",
          ExpressionAttributeValues: { ":none": null, ":zero": 0 },
        }),
      );
      return true;
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return false;
      throw error;
    }
  }

  /** Trips with an open risk, and the runs they watch. A scan is fine at hackathon scale. */
  async openRiskTrips(): Promise<OpenRiskTrip[]> {
    const trips: OpenRiskTrip[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const response = await this.db.send(
        new ScanCommand({
          TableName: this.tableName,
          FilterExpression: "alertState IN (:watch, :atRisk, :likelyMissed)",
          ExpressionAttributeValues: {
            ":watch": "WATCH",
            ":atRisk": "AT_RISK",
            ":likelyMissed": "LIKELY_MISSED",
          },
          ExpressionAttributeNames: { "#legs": "legs" },
          ProjectionExpression: "tripId, #legs",
          ExclusiveStartKey: startKey,
        }),
      );
      for (const item of response.Items ?? []) {
        const legs = (item.legs ?? []) as Pick<Trip["legs"][number], "runId">[];
        trips.push({ tripId: String(item.tripId), runIds: legs.map((leg) => leg.runId) });
      }
      startKey = response.LastEvaluatedKey;
    } while (startKey);
    return trips;
  }
}

export interface OwnedTrip {
  trip: Trip;
  ownerKeyHash: string | null;
}

export interface OpenRiskTrip {
  tripId: string;
  runIds: string[];
}
