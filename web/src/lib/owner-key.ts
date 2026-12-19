/**
 * A trip's owner key lives in its creator's link, after "#key=". Browsers never send that part of
 * a link to a server, not even in the Referer header, and the site stores nothing, so the key
 * stays with whoever holds the link. Without it the same page still shows the trip, but can't
 * change it.
 */
const OWNER_KEY = /^[A-Za-z0-9_-]{43}$/;

/** The owner key in a location hash such as "#key=...", or null. */
export function ownerKeyFrom(hash: string): string | null {
  const key = new URLSearchParams(hash.replace(/^#/, "")).get("key");
  return key && OWNER_KEY.test(key) ? key : null;
}

/** The page of a trip: anyone may open it. */
export const tripPath = (tripId: string) => `/trips/${encodeURIComponent(tripId)}`;

/** The same page with the owner key: only for the person who created the trip. */
export const privateTripPath = (tripId: string, ownerKey: string) =>
  `${tripPath(tripId)}#key=${ownerKey}`;
