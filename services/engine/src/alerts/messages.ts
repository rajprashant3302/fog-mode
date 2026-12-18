/**
 * The words the passenger reads. Short, specific and actionable: what changed, what to do, by
 * when. For example:
 *
 *   Connection at risk (62%). Your first train lost 25 minutes in the last hour.
 *   Decide by 21:45. Next option: 54321 at 23:40, 93% likely to make it.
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
  const recommendedChangedOnly =
    change.previousState === change.state &&
    change.previousRecommendedTrain !== change.recommendedTrain &&
    change.recommendedTrain;

  const subjectRaw = recommendedChangedOnly
    ? `Fog Mode: Next train now ${change.recommendedTrain}`
    : `Fog Mode: ${title} (${pct}%)`;
  const subject = subjectRaw.slice(0, 59);

  const parts: string[] = [`${title} (${pct}%). ${change.reason}`];
  if (change.decideBy) {
    parts.push(`Decide by ${hhmmIst(change.decideBy)}.`);
  }
  const topAlt = change.alternatives[0];
  if (topAlt) {
    const makePct = Math.round(topAlt.makeProbability * 100);
    parts.push(
      `Next option: ${topAlt.trainNumber} at ${hhmmIst(topAlt.departure)}, ${makePct}% likely (scheduled, live delay unknown).`,
    );
  }

  return {
    subject,
    text: parts.join(" ").slice(0, 399),
  };
}
