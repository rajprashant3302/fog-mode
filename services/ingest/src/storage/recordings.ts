/**
 * Raw RailRadar responses in S3, kept so any night can be replayed exactly.
 *
 * Key: raw/<trainNumber>/<startDate>/<fetchedAt>.json, one object per poll, including failed and
 * skipped polls (recorded as {"error": {...}}), because a replay must reproduce outages too.
 */
import {
  GetObjectCommand,
  PutObjectCommand,
  paginateListObjectsV2,
  type S3Client,
} from "@aws-sdk/client-s3";
import { parseIso, toIstIso } from "../lib/clock";

const prefixFor = (trainNumber: string, startDate: string) =>
  `raw/${encodeURIComponent(trainNumber)}/${startDate}/`;

export const recordingKey = (trainNumber: string, startDate: string, fetchedAt: Date) =>
  `${prefixFor(trainNumber, startDate)}${toIstIso(fetchedAt)}.json`;

export interface Recording {
  key: string;
  fetchedAt: Date;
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

  /** Every recording of one run, oldest first. Keys sort by time: fetchedAt has a fixed offset. */
  async *readRun(trainNumber: string, startDate: string): AsyncGenerator<Recording> {
    const pages = paginateListObjectsV2(
      { client: this.s3 },
      { Bucket: this.bucketName, Prefix: prefixFor(trainNumber, startDate) },
    );
    for await (const page of pages) {
      const keys = (page.Contents ?? []).flatMap((object) => (object.Key ? [object.Key] : []));
      for (const key of keys.sort()) {
        const object = await this.s3.send(
          new GetObjectCommand({ Bucket: this.bucketName, Key: key }),
        );
        const body = (await object.Body?.transformToString()) ?? "{}";
        yield {
          key,
          fetchedAt: parseIso(key.slice(key.lastIndexOf("/") + 1, -".json".length)),
          payload: JSON.parse(body) as Record<string, unknown>,
        };
      }
    }
  }
}
