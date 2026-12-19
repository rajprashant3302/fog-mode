/**
 * RailRadar's station list, cached in the (private) recordings bucket under stations/, so a cold
 * trips Lambda reads one S3 object instead of spending RailRadar quota. Never served whole.
 */
import { GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import type { Station } from "../stations/catalog";

export const STATION_LIST_KEY = "stations/en.json";

export interface SavedStationList {
  /** When RailRadar answered (ISO). */
  fetchedAt: string;
  stations: Station[];
}

export class StationListStore {
  constructor(
    private readonly bucketName: string,
    private readonly s3: S3Client,
  ) {}

  async get(): Promise<SavedStationList | undefined> {
    try {
      const object = await this.s3.send(
        new GetObjectCommand({ Bucket: this.bucketName, Key: STATION_LIST_KEY }),
      );
      const saved = JSON.parse((await object.Body?.transformToString()) ?? "null") as unknown;
      return isSavedList(saved) ? saved : undefined;
    } catch (error) {
      if (error instanceof Error && error.name === "NoSuchKey") return undefined;
      throw error;
    }
  }

  async put(list: SavedStationList): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucketName,
        Key: STATION_LIST_KEY,
        Body: JSON.stringify(list),
        ContentType: "application/json",
      }),
    );
  }
}

function isSavedList(value: unknown): value is SavedStationList {
  return (
    typeof value === "object" &&
    value !== null &&
    "fetchedAt" in value &&
    typeof value.fetchedAt === "string" &&
    "stations" in value &&
    Array.isArray(value.stations)
  );
}
