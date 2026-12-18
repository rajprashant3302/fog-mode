import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { DETAIL_TYPE, EVENT_SOURCE } from "@fogmode/contracts";
import { assertMatchesContract } from "@fogmode/contracts/testing";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { tripTick } from "../../src/events/details";
import { EventPublishError, EventPublisher } from "../../src/events/publisher";

const eventBridge = mockClient(EventBridgeClient);

beforeEach(() => {
  eventBridge.reset();
});

describe("tripTick", () => {
  it("matches the contract and uses IST", () => {
    const detail = tripTick("trip_1", new Date("2026-12-18T16:15:00Z"));
    expect(detail.now).toBe("2026-12-18T21:45:00+05:30");
    assertMatchesContract(detail, "trip-tick");
  });
});

describe("EventPublisher", () => {
  it("sends batches of ten from the ingest source", async () => {
    eventBridge.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [] });
    const publisher = new EventPublisher("fogmode-test", new EventBridgeClient({}));

    await publisher.publish(
      DETAIL_TYPE.tripTick,
      Array.from({ length: 23 }, (_, n) => ({ n })),
    );

    const calls = eventBridge.commandCalls(PutEventsCommand);
    expect(calls.map((call) => call.args[0].input.Entries?.length)).toEqual([10, 10, 3]);
    expect(calls[0]?.args[0].input.Entries?.[0]).toMatchObject({
      EventBusName: "fogmode-test",
      Source: EVENT_SOURCE.ingest,
      DetailType: DETAIL_TYPE.tripTick,
    });
  });

  it("throws when EventBridge rejects entries", async () => {
    eventBridge.on(PutEventsCommand).resolves({
      FailedEntryCount: 1,
      Entries: [{ ErrorCode: "InternalFailure" }, { EventId: "2" }],
    });
    const publisher = new EventPublisher("fogmode-test", new EventBridgeClient({}));

    await expect(publisher.publish(DETAIL_TYPE.tripTick, [{}, {}])).rejects.toThrow(
      EventPublishError,
    );
  });
});
