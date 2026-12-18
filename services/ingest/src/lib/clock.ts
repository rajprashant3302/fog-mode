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
