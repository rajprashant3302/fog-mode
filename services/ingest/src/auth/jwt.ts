/** Minimal HS256 JWT signing and verification using Node's built-in HMAC-SHA256. */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { APIGatewayProxyEventV2 } from "aws-lambda";

export interface JwtClaims {
  sub: string;
  email: string;
  name: string;
  iat: number;
  exp: number;
}

const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60;
/** Tolerated clock difference between the Lambdas that sign and verify. */
const CLOCK_SKEW_SECONDS = 60;

function signSegment(input: string, secret: string): string {
  return createHmac("sha256", secret).update(input).digest("base64url");
}

export function signJwt(
  subject: { sub: string; email: string; name: string },
  secret: string,
  options: { nowSeconds?: number; ttlSeconds?: number } = {},
): string {
  const iat = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = iat + (options.ttlSeconds ?? DEFAULT_TTL_SECONDS);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: subject.sub,
      email: subject.email,
      name: subject.name,
      iat,
      exp,
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = signSegment(signingInput, secret);
  return `${signingInput}.${signature}`;
}

export function verifyJwt(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): JwtClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, sigPart] = parts;
  if (!headerPart || !payloadPart || !sigPart) return null;

  const expectedSig = signSegment(`${headerPart}.${payloadPart}`, secret);
  const actualBuf = Buffer.from(sigPart);
  const expectedBuf = Buffer.from(expectedSig);
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  try {
    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8")) as {
      alg?: unknown;
      typ?: unknown;
    };
    if (header.alg !== "HS256") return null;

    const payload = JSON.parse(
      Buffer.from(payloadPart, "base64url").toString("utf8"),
    ) as Partial<JwtClaims>;
    if (
      typeof payload.sub !== "string" ||
      typeof payload.email !== "string" ||
      typeof payload.name !== "string" ||
      typeof payload.iat !== "number" ||
      typeof payload.exp !== "number"
    ) {
      return null;
    }
    if (payload.exp <= nowSeconds) return null;
    // Nothing here signs a token that starts later or lives longer than a session.
    if (payload.iat > nowSeconds + CLOCK_SKEW_SECONDS) return null;
    if (payload.exp - payload.iat > DEFAULT_TTL_SECONDS) return null;
    return {
      sub: payload.sub,
      email: payload.email,
      name: payload.name,
      iat: payload.iat,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

/** Extracts Bearer token from Authorization header if present (API Gateway lowercases keys). */
export function bearerTokenOf(event: APIGatewayProxyEventV2): string | null {
  const raw = event.headers?.authorization ?? event.headers?.Authorization ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(raw);
  return match?.[1] ?? null;
}
