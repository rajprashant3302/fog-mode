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

  /**
   * Send events in as few calls as the PutEvents limits allow. Every batch is sent even if an
   * earlier one partly failed; then it throws if any entry failed.
   */
  async publish(detailType: string, details: readonly object[]): Promise<void> {
    const entries = details.map((detail) => ({
      EventBusName: this.busName,
      Source: EVENT_SOURCE.ingest,
      DetailType: detailType,
      Detail: JSON.stringify(detail),
    }));
    let failed = 0;
    const codes = new Set<string>();
    for (const batch of batches(entries)) {
      const response = await this.client.send(new PutEventsCommand({ Entries: batch }));
      if (!response.FailedEntryCount) continue;
      failed += response.FailedEntryCount;
      for (const entry of response.Entries ?? []) if (entry.ErrorCode) codes.add(entry.ErrorCode);
    }
    if (failed > 0) {
      throw new EventPublishError(
        `${failed} ${detailType} events failed: ${[...codes].sort().join(", ")}`,
      );
    }
  }
}
