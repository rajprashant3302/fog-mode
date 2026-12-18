/**
 * Raw RailRadar responses in S3, kept so any night can be replayed exactly.
 *
 * Key: raw/<trainNumber>/<startDate>/<fetchedAt>.json, one object per call, including failed
 * calls (recorded as {"error": {...}}), because a replay must reproduce outages too.
 */
import { PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { toIstIso } from "../lib/clock";
import { notImplemented } from "../lib/not-implemented";

export const recordingKey = (trainNumber: string, startDate: string, fetchedAt: Date) =>
  `raw/${trainNumber}/${startDate}/${toIstIso(fetchedAt)}.json`;

export interface Recording {
  key: string;
  payload: Record<string, unknown>;
}

export class RecordingsStore {
  constructor(
    private readonly bucketName: string,
    private readonly s3: S3Client,
  ) {}

  async put(
    trainNumber: string,
    startDate: string,
    fetchedAt: Date,
    payload: Record<string, unknown>,
  ): Promise<string> {
    const key = recordingKey(trainNumber, startDate, fetchedAt);
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucketName,
        Key: key,
        Body: JSON.stringify(payload),
        ContentType: "application/json",
      }),
    );
    return key;
  }

  /** Every recording of one run, in the order the calls were made. */
  async *readRun(_trainNumber: string, _startDate: string): AsyncGenerator<Recording> {
    // TODO(mrinal): paginate ListObjectsV2 on prefix raw/<trainNumber>/<startDate>/. Keys sort by
    // time because fetchedAt is ISO 8601 with a fixed offset.
    yield notImplemented("RecordingsStore.readRun");
  }
}
