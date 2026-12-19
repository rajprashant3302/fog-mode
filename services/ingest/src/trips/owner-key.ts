/**
 * Who may change a trip. There are no accounts: whoever creates a trip gets a random owner key,
 * once, and every change to the trip (stopping it, sending a phone location) must present it as
 * "Authorization: Bearer <key>". Reading needs only the trip's link.
 *
 * The Trips table keeps only the key's SHA-256, so the table, a backup or a log line is no use
 * for changing a trip.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { ApiError } from "./errors";

/** 32 random bytes in base64url: 43 characters. */
export const OWNER_KEY = /^[A-Za-z0-9_-]{43}$/;

export function newOwnerKey(): string {
  return randomBytes(32).toString("base64url");
}

export function hashOwnerKey(key: string): string {
  return createHash("sha256").update(key).digest("base64url");
}

/** Whether `key` is the one whose hash was saved. A trip saved without a hash has no owner. */
export function isOwnerKey(key: string, savedHash: string | null | undefined): boolean {
  if (!savedHash || !OWNER_KEY.test(key)) return false;
  const given = Buffer.from(hashOwnerKey(key));
  const saved = Buffer.from(savedHash);
  return given.length === saved.length && timingSafeEqual(given, saved);
}

export const ownerKeyRequired = () =>
  new ApiError(
    401,
    "OWNER_KEY_REQUIRED",
    "Only the person who created this trip can change it. Open the private link you got then.",
  );

export const notTripOwner = () =>
  new ApiError(
    403,
    "NOT_TRIP_OWNER",
    "This link can't change the trip. Use the private link you got when you created it.",
  );

/** The key from "Authorization: Bearer <key>". API Gateway lowercases header names. */
export function ownerKeyOf(event: APIGatewayProxyEventV2): string {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(event.headers?.authorization ?? "");
  if (!match?.[1]) throw ownerKeyRequired();
  return match[1];
}
