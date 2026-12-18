/**
 * Route shapes for snapping phone fixes, cached in the recordings bucket under routes/.
 *
 * Fetched from RailRadar the first time a passenger on that train shares their location, then
 * reused: a train's route doesn't change between runs.
 */
import { GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import type { RoutePoint } from "../location/snap";

const routeKey = (trainNumber: string) => `routes/${encodeURIComponent(trainNumber)}.json`;

export class RouteStore {
  constructor(
    private readonly bucketName: string,
    private readonly s3: S3Client,
  ) {}

  async get(trainNumber: string): Promise<RoutePoint[] | undefined> {
    try {
      const object = await this.s3.send(
        new GetObjectCommand({ Bucket: this.bucketName, Key: routeKey(trainNumber) }),
      );
      return JSON.parse((await object.Body?.transformToString()) ?? "[]") as RoutePoint[];
    } catch (error) {
      if (error instanceof Error && error.name === "NoSuchKey") return undefined;
      throw error;
    }
  }

  async put(trainNumber: string, route: readonly RoutePoint[]): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucketName,
        Key: routeKey(trainNumber),
        Body: JSON.stringify(route),
        ContentType: "application/json",
      }),
    );
  }
}
