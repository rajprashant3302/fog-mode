/** Time helpers. Times are stored and sent as ISO 8601 strings with the IST offset, +05:30. */

const IST_OFFSET_MINUTES = 5 * 60 + 30;

/** Format as 2026-12-18T21:04:00+05:30. IST has no daylight saving, so the offset is fixed. */
export function toIstIso(moment: Date): string {
  if (Number.isNaN(moment.getTime())) throw new Error("Invalid date");
  const shifted = new Date(moment.getTime() + IST_OFFSET_MINUTES * 60_000);
  return `${shifted.toISOString().slice(0, 19)}+05:30`;
}

/** Parse an ISO 8601 string that carries an offset or Z. Refuses strings without one. */
export function parseIso(value: string): Date {
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(value)) throw new Error(`Time without an offset: ${value}`);
  const moment = new Date(value);
  if (Number.isNaN(moment.getTime())) throw new Error(`Not a time: ${value}`);
  return moment;
}

export function minutesBetween(earlier: Date, later: Date): number {
  return (later.getTime() - earlier.getTime()) / 60_000;
}

export const addMinutes = (moment: Date, minutes: number) =>
  new Date(moment.getTime() + minutes * 60_000);

/** True for a real calendar date written as YYYY-MM-DD. */
export function isDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && addDays(value, 0) === value;
}

/** Add whole days to a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  const moment = new Date(`${date}T00:00:00Z`);
  moment.setUTCDate(moment.getUTCDate() + days);
  return Number.isNaN(moment.getTime()) ? "" : moment.toISOString().slice(0, 10);
}

/** The IST calendar date of a moment. */
export const istDate = (moment: Date) => toIstIso(moment).slice(0, 10);

/** A wall-clock time ("HH:MM") in IST on a date. */
export const istAt = (date: string, time: string) => parseIso(`${date}T${time}:00+05:30`);

/** Normalise any ISO time with an offset to IST, or null when it isn't one. */
export function toIstIsoOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return toIstIso(parseIso(value));
  } catch {
    return null;
  }
}
