import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ENGINE_OWNED_TRIP_FIELDS, type Trip, type Verdict } from "@fogmode/contracts";
import { loadExample } from "@fogmode/contracts/testing";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { TripsStore } from "../../src/storage/trips";

const dynamo = mockClient(DynamoDBDocumentClient);
const store = new TripsStore("trips", DynamoDBDocumentClient.from(new DynamoDBClient({})));
const trip = loadExample<Trip>("trip.with-verdict");
const write = {
  verdict: trip.verdict as Verdict,
  alertState: "AT_RISK" as const,
  pushCount: 2,
  expectedPushCount: 1,
  expectedAlertState: "WATCH" as const,
  expectedUpdatedAt: "2026-12-18T21:00:00+05:30",
};

beforeEach(() => {
  dynamo.reset();
});

describe("TripsStore.writeVerdict", () => {
  it("sets only the fields the engine owns, which IAM also enforces", async () => {
    dynamo.on(UpdateCommand).resolves({});
    await expect(store.writeVerdict(trip.tripId, write)).resolves.toBe(true);

    const input = dynamo.commandCalls(UpdateCommand)[0]?.args[0].input;
    const setFields = (input?.UpdateExpression ?? "")
      .replace(/^SET /, "")
      .split(",")
      .map((part) => part.split("=")[0]?.trim());
    expect(setFields.sort()).toEqual([...ENGINE_OWNED_TRIP_FIELDS].sort());
    expect(input?.ConditionExpression).toBe(
      "attribute_exists(tripId) AND pushCount = :expectedCount AND alertState = :expectedState AND verdict.updatedAt = :expectedUpdatedAt",
    );
    expect(input?.ExpressionAttributeValues).toMatchObject({
      ":expectedCount": 1,
      ":expectedState": "WATCH",
      ":expectedUpdatedAt": "2026-12-18T21:00:00+05:30",
    });
  });

  it("checks for nulls on a trip's first verdict", async () => {
    dynamo.on(UpdateCommand).resolves({});
    await store.writeVerdict(trip.tripId, {
      ...write,
      expectedPushCount: 0,
      expectedAlertState: null,
      expectedUpdatedAt: null,
    });
    const input = dynamo.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(input?.ConditionExpression).toBe(
      "attribute_exists(tripId) AND pushCount = :expectedCount AND attribute_type(alertState, :null) AND attribute_type(verdict, :null)",
    );
    expect(input?.ExpressionAttributeValues?.[":null"]).toBe("NULL");
  });

  it("resolves false when another write moved pushCount first", async () => {
    dynamo
      .on(UpdateCommand)
      .rejects(new ConditionalCheckFailedException({ message: "moved", $metadata: {} }));
    await expect(store.writeVerdict(trip.tripId, write)).resolves.toBe(false);
  });
});
