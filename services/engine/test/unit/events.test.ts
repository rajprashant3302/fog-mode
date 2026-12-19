import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { DETAIL_TYPE, EVENT_SOURCE, type TrainRunUpdated } from "@fogmode/contracts";
import { assertMatchesContract, loadExample } from "@fogmode/contracts/testing";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { connectionRiskChanged } from "../../src/events/details";
import { EventPublishError, EventPublisher } from "../../src/events/publisher";

const eventBridge = mockClient(EventBridgeClient);

beforeEach(() => {
  eventBridge.reset();
});

describe("connectionRiskChanged", () => {
  it("matches the contract", () => {
    const detail = connectionRiskChanged({
      tripId: "trip_1",
      now: new Date("2026-12-18T15:34:00Z"),
      station: "CNB",
      connectionIndex: 0,
      connectionCount: 2,
      previousState: "WATCH",
      state: "AT_RISK",
      missProbability: 0.623_456,
      reason: "Your first train lost 25 minutes in the last hour.",
      decideBy: new Date("2026-12-18T16:15:00Z"),
      alternatives: [],
      push: true,
    });
    expect(detail.now).toBe("2026-12-18T21:04:00+05:30");
    expect(detail.missProbability).toBe(0.6235);
    assertMatchesContract(detail, "connection-risk-changed");
  });
});

describe("contract examples as input", () => {
  it.each(["train-run-updated.live", "train-run-updated.api-down", "train-run-updated.phone"])(
    "%s is a TrainRunUpdated the engine can read",
    (name) => {
      const update = loadExample<TrainRunUpdated>(name);
      expect(update.stops.some((stop) => stop.code === "CHG")).toBe(true);
    },
  );
});

describe("EventPublisher", () => {
  it("sends from the engine source", async () => {
    eventBridge.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [] });
    await new EventPublisher("fogmode-test", new EventBridgeClient({})).publish(
      DETAIL_TYPE.connectionRiskChanged,
      [{}],
    );
    expect(eventBridge.commandCalls(PutEventsCommand)[0]?.args[0].input.Entries?.[0]).toMatchObject(
      {
        Source: EVENT_SOURCE.engine,
        DetailType: DETAIL_TYPE.connectionRiskChanged,
      },
    );
  });

  it("throws when EventBridge rejects entries", async () => {
    eventBridge
      .on(PutEventsCommand)
      .resolves({ FailedEntryCount: 1, Entries: [{ ErrorCode: "ThrottlingException" }] });
    await expect(
      new EventPublisher("fogmode-test", new EventBridgeClient({})).publish(
        DETAIL_TYPE.connectionRiskChanged,
        [{}],
      ),
    ).rejects.toThrow(EventPublishError);
  });
});
