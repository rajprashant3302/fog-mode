/** Put ingest's events on the Fog Mode bus. */
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { EVENT_SOURCE } from "@fogmode/contracts";

/** PutEvents takes at most 10 entries and 256 KB per call. */
const MAX_ENTRIES_PER_CALL = 10;
const MAX_BYTES_PER_CALL = 240 * 1024;

export class EventPublishError extends Error {
  override name = "EventPublishError";
}

interface Entry {
  EventBusName: string;
  Source: string;
  DetailType: string;
  Detail: string;
}

/** How EventBridge counts an entry's size: its strings in UTF-8, plus 14 for the time. */
const entrySize = (entry: Entry) =>
  14 +
  Buffer.byteLength(entry.Source) +
  Buffer.byteLength(entry.DetailType) +
  Buffer.byteLength(entry.Detail);

/** Split entries into calls that each fit both limits. */
function batches(entries: Entry[]): Entry[][] {
  const result: Entry[][] = [];
  let current: Entry[] = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = entrySize(entry);
    if (
      current.length === MAX_ENTRIES_PER_CALL ||
      (current.length > 0 && bytes + size > MAX_BYTES_PER_CALL)
    ) {
      result.push(current);
      current = [];
      bytes = 0;
    }
    current.push(entry);
    bytes += size;
  }
  if (current.length > 0) result.push(current);
  return result;
}

export class EventPublisher {
  constructor(
    private readonly busName: string,
    private readonly client: EventBridgeClient = new EventBridgeClient({}),
  ) {}

  /** Send events in as few calls as the PutEvents limits allow. Throws if any entry fails. */
  async publish(detailType: string, details: readonly object[]): Promise<void> {
    const entries = details.map((detail) => ({
      EventBusName: this.busName,
      Source: EVENT_SOURCE.ingest,
      DetailType: detailType,
      Detail: JSON.stringify(detail),
    }));
    for (const batch of batches(entries)) {
      const response = await this.client.send(new PutEventsCommand({ Entries: batch }));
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
