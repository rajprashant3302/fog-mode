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
    expect(input?.ConditionExpression).toContain("pushCount = :expected");
  });

  it("resolves false when another write moved pushCount first", async () => {
    dynamo
      .on(UpdateCommand)
      .rejects(new ConditionalCheckFailedException({ message: "moved", $metadata: {} }));
    await expect(store.writeVerdict(trip.tripId, write)).resolves.toBe(false);
  });
});
