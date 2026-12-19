// Serves the web app from its S3 bucket over HTTPS, behind an API Gateway HTTP API. No CDN.
//
//   - Paths whose last segment has no dot (/trips/abc) are app routes and get index.html.
//   - Every response carries the security headers (CSP, HSTS, no framing).
//   - Cache-Control comes from the object, as the deploy uploaded it: hashed /assets/ files are
//     immutable, everything else is revalidated. ETag and If-None-Match give 304s.
//   - Text is gzipped when the browser accepts it.
//   - A trip's page (/trips/<id>) is reachable only through its link: search engines are told not
//     to index or follow it, in case a passenger posts the link somewhere public.
// Plain JavaScript on the Lambda runtime's own AWS SDK, so it needs no build step.

import { gzipSync } from "node:zlib";
import { GetObjectCommand, NoSuchKey, S3Client } from "@aws-sdk/client-s3";

const REGION = process.env.AWS_REGION ?? "ap-south-1";

export const SECURITY_HEADERS = {
  "content-security-policy": [
    "default-src 'self'",
    "script-src 'self'",
    // Toasts (sonner) and the dialog scroll lock add <style> elements at run time. Inline styles
    // can't run code, so this is the usual trade; scripts stay 'self' only.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' https://*.execute-api.${REGION}.amazonaws.com`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "geolocation=(self), camera=(), microphone=(), payment=(), usb=()",
};

const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  map: "application/json",
  txt: "text/plain; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  ico: "image/x-icon",
  webmanifest: "application/manifest+json",
  woff2: "font/woff2",
};
const COMPRESSIBLE = new Set([
  "html",
  "js",
  "mjs",
  "css",
  "json",
  "map",
  "txt",
  "svg",
  "webmanifest",
]);

/** The S3 key for a request path, or null for a path that can't be a file. */
export function keyFor(rawPath) {
  let path;
  try {
    path = decodeURIComponent(rawPath || "/");
  } catch {
    return null;
  }
  const last = path.slice(path.lastIndexOf("/") + 1);
  if (!last.includes(".")) return "index.html";
  const key = path.replace(/^\/+/, "");
  if (key.split("/").some((part) => part === ".." || part === "")) return null;
  return key;
}

// If-None-Match may list several tags and mark them weak (W/"..."): compare the bare values.
const bareTag = (tag) => tag.trim().replace(/^W\//, "");
const matches = (ifNoneMatch, etag) =>
  ifNoneMatch.trim() === "*" ||
  ifNoneMatch.split(",").some((tag) => bareTag(tag) === bareTag(etag));

const page = (statusCode, text, extra = {}) => ({
  statusCode,
  headers: {
    ...SECURITY_HEADERS,
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    ...extra,
  },
  body: text,
});

/**
 * Answer one request. load(key) resolves { body: Uint8Array, etag, cacheControl } or null when
 * there is no such object.
 */
export async function serve(event, load) {
  const method = event.requestContext?.http?.method ?? "GET";
  if (method !== "GET" && method !== "HEAD")
    return page(405, "Method not allowed", { allow: "GET, HEAD" });

  const key = keyFor(event.rawPath);
  if (!key) return page(404, "Not found");
  const file = await load(key);
  if (!file) return page(404, "Not found");

  const extension = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  const headers = {
    ...SECURITY_HEADERS,
    "content-type": TYPES[extension] ?? "application/octet-stream",
    "cache-control": file.cacheControl ?? "no-cache",
    vary: "accept-encoding",
  };
  if ((event.rawPath ?? "").startsWith("/trips/")) headers["x-robots-tag"] = "noindex, nofollow";

  const requestHeaders = event.headers ?? {};
  let body = Buffer.from(file.body);
  const gzip =
    COMPRESSIBLE.has(extension) &&
    body.length > 1024 &&
    /\bgzip\b/.test(requestHeaders["accept-encoding"] ?? "");
  // The tag names the stored bytes; a gzipped copy is the same content, so it gets the weak form.
  if (file.etag) headers.etag = gzip ? `W/${file.etag}` : file.etag;

  if (
    file.etag &&
    requestHeaders["if-none-match"] &&
    matches(requestHeaders["if-none-match"], file.etag)
  ) {
    return { statusCode: 304, headers, body: "" };
  }
  if (gzip) {
    body = gzipSync(body);
    headers["content-encoding"] = "gzip";
  }
  return {
    statusCode: 200,
    headers,
    body: method === "HEAD" ? "" : body.toString("base64"),
    isBase64Encoded: method !== "HEAD",
  };
}

// ------------------------------------------------------------------ S3

const s3 = new S3Client({});
// Hashed assets never change once uploaded, so a warm container keeps them. Other files are read
// every time, so a deploy shows at once.
const assetCache = new Map();

async function loadFromS3(key) {
  const cached = assetCache.get(key);
  if (cached) return cached;
  try {
    const object = await s3.send(
      new GetObjectCommand({ Bucket: process.env.SITE_BUCKET, Key: key }),
    );
    const file = {
      body: await object.Body.transformToByteArray(),
      etag: object.ETag,
      cacheControl: object.CacheControl,
    };
    if (key.startsWith("assets/")) assetCache.set(key, file);
    return file;
  } catch (error) {
    if (error instanceof NoSuchKey || error?.name === "NoSuchKey") return null;
    throw error;
  }
}

export const handler = (event) => serve(event, loadFromS3);
