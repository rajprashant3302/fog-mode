/**
 * The words the passenger reads. Short, specific and actionable: what changed, what to do, by
 * when. For example:
 *
 *   Connection at risk (62%). Your first train lost 25 minutes in the last hour.
 *   Decide by 21:45. Next option: 54321 at 23:40, 93% likely to make it.
 */
import type { AlertState, ConnectionRiskChanged, Trip, Verdict } from "@fogmode/contracts";
import { SAFE_MAKE_PROBABILITY } from "../alternatives/ranking";

export interface Message {
  /** Email subject, under 60 characters. */
  subject: string;
  /** Plain text for email and Telegram, under 400 characters. */
  text: string;
}

export type CallLanguage = "en" | "hi";
export type PollyLanguageCode = "en-IN" | "hi-IN";

export interface CallText {
  text: string;
  language: CallLanguage;
  pollyLanguageCode: PollyLanguageCode;
}

export type CallVerdictInput = Pick<Verdict, "alternatives"> & {
  state?: AlertState;
  recommendedTrain?: string | null;
};

const POLLY_LANGUAGE_CODE: Record<CallLanguage, PollyLanguageCode> = {
  en: "en-IN",
  hi: "hi-IN",
};

interface CallTemplate {
  intro: string;
  states: Record<AlertState, (station: string) => string>;
  noBackupNeeded: string;
  safeTrain: (trainNumber: string, time: string) => string;
  riskyTrain: (trainNumber: string, time: string) => string;
  noSafeTrain: string;
  closing: string;
}

const CALL_TEMPLATES: Record<CallLanguage, CallTemplate> = {
  en: {
    intro: "This is an automated Fog Mode alert.",
    states: {
      ON_TRACK: (station) => `Your connection at ${station} is back on track.`,
      WATCH: (station) => `Your connection at ${station} is getting tight.`,
      AT_RISK: (station) => `Your connection at ${station} is at risk.`,
      LIKELY_MISSED: (station) => `Your connection at ${station} is likely to be missed.`,
      MADE: (station) => `Good news. You made your connection at ${station}.`,
      MISSED: (station) => `Your connection at ${station} was missed.`,
    },
    noBackupNeeded: "No backup train is needed.",
    safeTrain: (trainNumber, time) => `Next train ${trainNumber} leaves at ${time}.`,
    riskyTrain: (trainNumber, time) =>
      `No safe next train is available. Closest option ${trainNumber} leaves at ${time}.`,
    noSafeTrain: "No safe next train is available right now.",
    closing: "Details were sent by message.",
  },
  hi: {
    intro: "यह फ़ॉग मोड का स्वचालित अलर्ट है।",
    states: {
      ON_TRACK: (station) => `${station} पर आपका कनेक्शन अब समय पर है।`,
      WATCH: (station) => `${station} पर कनेक्शन का समय बहुत कम बचा है।`,
      AT_RISK: (station) => `${station} पर आपका कनेक्शन जोखिम में है।`,
      LIKELY_MISSED: (station) => `${station} पर आपका कनेक्शन छूटने की संभावना है।`,
      MADE: (station) => `अच्छी खबर है। ${station} पर आपका कनेक्शन मिल गया है।`,
      MISSED: (station) => `${station} पर आपका कनेक्शन छूट गया है।`,
    },
    noBackupNeeded: "अब दूसरी ट्रेन की ज़रूरत नहीं है।",
    safeTrain: (trainNumber, time) => `अगली ट्रेन ${trainNumber} ${time} बजे छूटेगी।`,
    riskyTrain: (trainNumber, time) =>
      `अभी कोई सुरक्षित अगली ट्रेन नहीं है। सबसे करीबी ट्रेन ${trainNumber} ${time} बजे छूटेगी।`,
    noSafeTrain: "अभी कोई सुरक्षित अगली ट्रेन उपलब्ध नहीं है।",
    closing: "पूरी जानकारी संदेश से भेज दी गई है।",
  },
};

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

/** Short spoken alert script for automated calls, in English or Devanagari Hindi. */
export function renderCallText(verdict: CallVerdictInput, trip: Trip): CallText {
  const language: CallLanguage = trip.contact.language ?? "en";
  const copy = CALL_TEMPLATES[language];
  const state: AlertState = verdict.state ?? trip.alertState ?? "AT_RISK";
  const topAlt =
    (verdict.recommendedTrain
      ? verdict.alternatives.find((alt) => alt.trainNumber === verdict.recommendedTrain)
      : undefined) ?? verdict.alternatives[0];

  let nextTrainLine: string;
  if (state === "MADE") {
    nextTrainLine = copy.noBackupNeeded;
  } else if (topAlt) {
    const depTime = hhmmIst(topAlt.departure);
    nextTrainLine =
      topAlt.makeProbability >= SAFE_MAKE_PROBABILITY
        ? copy.safeTrain(topAlt.trainNumber, depTime)
        : copy.riskyTrain(topAlt.trainNumber, depTime);
  } else {
    nextTrainLine = copy.noSafeTrain;
  }

  return {
    text: [copy.intro, copy.states[state](trip.changeStation), nextTrainLine, copy.closing].join(
      " ",
    ),
    language,
    pollyLanguageCode: POLLY_LANGUAGE_CODE[language],
  };
}
