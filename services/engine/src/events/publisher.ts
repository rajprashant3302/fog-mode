/** Put the engine's events on the Fog Mode bus. */
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { EVENT_SOURCE } from "@fogmode/contracts";

const MAX_ENTRIES_PER_CALL = 10;

export class EventPublishError extends Error {
  override name = "EventPublishError";
}

export class EventPublisher {
  constructor(
    private readonly busName: string,
    private readonly client: EventBridgeClient = new EventBridgeClient({}),
  ) {}

  /** Send events in batches of ten, the PutEvents limit. Throws if any entry fails. */
  async publish(detailType: string, details: readonly object[]): Promise<void> {
    for (let start = 0; start < details.length; start += MAX_ENTRIES_PER_CALL) {
      const batch = details.slice(start, start + MAX_ENTRIES_PER_CALL);
      const response = await this.client.send(
        new PutEventsCommand({
          Entries: batch.map((detail) => ({
            EventBusName: this.busName,
            Source: EVENT_SOURCE.engine,
            DetailType: detailType,
            Detail: JSON.stringify(detail),
          })),
        }),
      );
      if (response.FailedEntryCount) {
        const codes = new Set(
          (response.Entries ?? []).flatMap((e) => (e.ErrorCode ? [e.ErrorCode] : [])),
        );
        throw new EventPublishError(
          `${response.FailedEntryCount} ${detailType} events failed: ${[...codes].sort().join(", ")}`,
        );
      }
    }
  }
}
