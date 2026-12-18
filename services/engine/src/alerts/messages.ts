/**
 * The words the passenger reads. Short, specific and actionable: what changed, what to do, by
 * when. For example:
 *
 *   Connection at risk (62%). Your first train lost 25 minutes in the last hour.
 *   Decide by 21:45. Next option: 54321 at 23:40, 93% likely to make it.
 */
import type { ConnectionRiskChanged } from "@fogmode/contracts";
import { notImplemented } from "../lib/not-implemented";

export interface Message {
  /** Email subject, under 60 characters. */
  subject: string;
  /** Plain text for email and Telegram, under 400 characters. */
  text: string;
}

export function renderMessage(_change: ConnectionRiskChanged): Message {
  return notImplemented("renderMessage"); // TODO(prashant)
}
