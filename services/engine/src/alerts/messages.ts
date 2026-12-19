/**
 * The words the passenger reads. Short, specific and actionable: which change, what changed,
 * what to do, by when. For example:
 *
 *   Connection at risk at CNB, change 1 of 2 (62%). Train 12345 is 25 min late.
 *   Decide by 21:45. Next option: 54321 at 23:40, 93% likely, keeps your next change.
 */
import type { AlertState, ConnectionRiskChanged } from "@fogmode/contracts";

export interface Message {
  /** Email subject, under 60 characters. */
  subject: string;
  /** Plain text for email and Telegram, under 400 characters. */
  text: string;
}

const STATE_TITLE: Record<AlertState, string> = {
  ON_TRACK: "Connection on track",
  WATCH: "Connection tight",
  AT_RISK: "Connection at risk",
  LIKELY_MISSED: "Connection likely missed",
  MADE: "Connection made",
  MISSED: "Connection missed",
};

const hhmmIst = (iso: string) => iso.slice(11, 16);

export function renderMessage(change: ConnectionRiskChanged): Message {
  const pct = Math.round(change.missProbability * 100);
  const title = STATE_TITLE[change.state];
  // A decided connection has no probability worth quoting.
  const odds = change.state === "MADE" || change.state === "MISSED" ? "" : ` (${pct}%)`;
  const which =
    change.connectionCount > 1
      ? `, change ${change.connectionIndex + 1} of ${change.connectionCount}`
      : "";
  const recommendedChangedOnly =
    change.previousState === change.state &&
    change.previousRecommendedTrain !== change.recommendedTrain &&
    change.recommendedTrain;

  const subjectRaw = recommendedChangedOnly
    ? `Fog Mode: Next train now ${change.recommendedTrain}`
    : `Fog Mode: ${title} at ${change.station}${odds}`;
  const subject = subjectRaw.slice(0, 59);

  const parts: string[] = [`${title} at ${change.station}${which}${odds}. ${change.reason}`];
  if (change.decideBy) {
    parts.push(`Decide by ${hhmmIst(change.decideBy)}.`);
  }
  const topAlt = change.alternatives[0];
  if (topAlt) {
    const makePct = Math.round(topAlt.makeProbability * 100);
    const onward =
      topAlt.keepsNextConnection === true
        ? ", keeps your next change"
        : topAlt.keepsNextConnection === false
          ? ", but misses your next change"
          : "";
    parts.push(
      `Next option: ${topAlt.trainNumber} at ${hhmmIst(topAlt.departure)}, ${makePct}% likely${onward} (scheduled, live delay unknown).`,
    );
  }

  return {
    subject,
    text: parts.join(" ").slice(0, 399),
  };
}
