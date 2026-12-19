/** Password hashing and constant-time verification using Node's built-in scrypt. */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const KEY_BYTES = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, KEY_BYTES).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

/**
 * Login checks this when the email has no account, so an unknown email costs the same scrypt
 * time as a wrong password and response times don't reveal who has signed up.
 */
let unknownUserHash: string | undefined;
export function burnPasswordCheck(password: string): false {
  unknownUserHash ??= hashPassword("no account has this password");
  verifyPassword(password, unknownUserHash);
  return false;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const actual = scryptSync(password, salt, KEY_BYTES);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
