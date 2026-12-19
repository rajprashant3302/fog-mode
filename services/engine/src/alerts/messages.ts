/**
 * The words the passenger reads and hears. Short, specific and actionable: which change, what
 * changed, what to do, by when.
 *
 * Text example:
 *   Connection at risk at CNB, change 1 of 2 (62%). Train 12345 is 25 min late.
 *   Decide by 21:45. Next option: 54321 at 23:40, 93% likely, keeps your next change.
 */
import type {
  AlertState,
  Alternative,
  ConnectionRiskChanged,
  ConnectionVerdict,
  Trip,
  Verdict,
} from "@fogmode/contracts";
import { SAFE_MAKE_PROBABILITY } from "../alternatives/ranking";
import { lookupStationName, lookupTrainName, speakSpaced } from "./directory";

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

export type CallVerdictInput =
  | ConnectionRiskChanged
  | ConnectionVerdict
  | (Verdict & { state?: AlertState; station?: string; recommendedTrain?: string | null })
  | {
      alternatives: Pick<Alternative, "trainNumber" | "departure" | "makeProbability">[];
      state?: AlertState;
      station?: string;
      recommendedTrain?: string | null;
    };

const POLLY_LANGUAGE_CODE: Record<CallLanguage, PollyLanguageCode> = {
  en: "en-IN",
  hi: "hi-IN",
};

interface CallTemplate {
  intro: string;
  station: (code: string) => string;
  train: (trainNumber: string) => string;
  states: Record<AlertState, (station: string, arrivingTrain: string | null) => string>;
  noBackupNeeded: string;
  safeTrain: (train: string, time: string) => string;
  riskyTrain: (train: string, time: string) => string;
  noSafeTrain: string;
  closing: string;
}

function formatStation(code: string, lang: CallLanguage): string {
  const spokenCode = speakSpaced(code);
  const name = lookupStationName(code);
  if (!name) {
    return lang === "hi" ? `स्टेशन ${spokenCode}` : `station ${spokenCode}`;
  }
  return lang === "hi" ? `${name}, स्टेशन कोड ${spokenCode}` : `${name}, station code ${spokenCode}`;
}

function formatTrain(trainNumber: string, lang: CallLanguage): string {
  const spokenNumber = speakSpaced(trainNumber);
  const name = lookupTrainName(trainNumber);
  if (!name) {
    return lang === "hi" ? `ट्रेन संख्या ${spokenNumber}` : `train number ${spokenNumber}`;
  }
  return lang === "hi"
    ? `ट्रेन संख्या ${spokenNumber}, ${name}`
    : `train number ${spokenNumber}, ${name}`;
}

const CALL_TEMPLATES: Record<CallLanguage, CallTemplate> = {
  en: {
    intro: "This is an automated Fog Mode alert.",
    station: (code) => formatStation(code, "en"),
    train: (trainNumber) => formatTrain(trainNumber, "en"),
    states: {
      ON_TRACK: (station, train) =>
        train
          ? `Your connection for ${train} at ${station} is back on track.`
          : `Your connection at ${station} is back on track.`,
      WATCH: (station, train) =>
        train
          ? `Your connection for ${train} at ${station} is getting tight.`
          : `Your connection at ${station} is getting tight.`,
      AT_RISK: (station, train) =>
        train
          ? `Your connection for ${train} at ${station} is at risk.`
          : `Your connection at ${station} is at risk.`,
      LIKELY_MISSED: (station, train) =>
        train
          ? `Your connection for ${train} at ${station} is likely to be missed.`
          : `Your connection at ${station} is likely to be missed.`,
      MADE: (station, train) =>
        train
          ? `Good news. You made your connection for ${train} at ${station}.`
          : `Good news. You made your connection at ${station}.`,
      MISSED: (station, train) =>
        train
          ? `Your connection for ${train} at ${station} was missed.`
          : `Your connection at ${station} was missed.`,
    },
    noBackupNeeded: "No backup train is needed.",
    safeTrain: (train, time) => `Next ${train}, leaves at ${time}.`,
    riskyTrain: (train, time) =>
      `No safe next train is available. Closest option ${train}, leaves at ${time}.`,
    noSafeTrain: "No safe next train is available right now.",
    closing: "Details were sent by message.",
  },
  hi: {
    intro: "यह फ़ॉग मोड का स्वचालित अलर्ट है।",
    station: (code) => formatStation(code, "hi"),
    train: (trainNumber) => formatTrain(trainNumber, "hi"),
    states: {
      ON_TRACK: (station, train) =>
        train
          ? `${station} पर ${train} के लिए आपका कनेक्शन अब समय पर है।`
          : `${station} पर आपका कनेक्शन अब समय पर है।`,
      WATCH: (station, train) =>
        train
          ? `${station} पर ${train} के लिए कनेक्शन का समय बहुत कम बचा है।`
          : `${station} पर कनेक्शन का समय बहुत कम बचा है।`,
      AT_RISK: (station, train) =>
        train
          ? `${station} पर ${train} के लिए आपका कनेक्शन जोखिम में है।`
          : `${station} पर आपका कनेक्शन जोखिम में है।`,
      LIKELY_MISSED: (station, train) =>
        train
          ? `${station} पर ${train} के लिए आपका कनेक्शन छूटने की संभावना है।`
          : `${station} पर आपका कनेक्शन छूटने की संभावना है।`,
      MADE: (station, train) =>
        train
          ? `अच्छी खबर है। ${station} पर ${train} का आपका कनेक्शन मिल गया है।`
          : `अच्छी खबर है। ${station} पर आपका कनेक्शन मिल गया है।`,
      MISSED: (station, train) =>
        train
          ? `${station} पर ${train} का आपका कनेक्शन छूट गया है।`
          : `${station} पर आपका कनेक्शन छूट गया है।`,
    },
    noBackupNeeded: "अब दूसरी ट्रेन की ज़रूरत नहीं है।",
    safeTrain: (train, time) => `अगली ${train}, ${time} बजे छूटेगी।`,
    riskyTrain: (train, time) =>
      `अभी कोई सुरक्षित अगली ट्रेन नहीं है। सबसे करीबी ${train}, ${time} बजे छूटेगी।`,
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

/** Short railway-announcement style spoken script for automated calls, in English or Devanagari Hindi. */
export function renderCallText(verdict: CallVerdictInput, trip: Trip): CallText {
  const language: CallLanguage = trip.contact.language ?? "en";
  const copy = CALL_TEMPLATES[language];
  const focused =
    "alternatives" in verdict
      ? undefined
      : (verdict.connections[verdict.focus] ?? verdict.connections[0]);
  const alternatives =
    "alternatives" in verdict ? verdict.alternatives : (focused?.alternatives ?? []);
  const state: AlertState = verdict.state ?? focused?.state ?? trip.alertState ?? "AT_RISK";
  const connectionIndex =
    "connectionIndex" in verdict ? verdict.connectionIndex : (trip.verdict?.focus ?? 0);
  const stationCode =
    ("station" in verdict ? verdict.station : undefined) ??
    focused?.station ??
    trip.legs[connectionIndex]?.toStation ??
    "";
  const arrivingTrainNumber = trip.legs[connectionIndex]?.trainNumber;
  const arrivingTrain = arrivingTrainNumber ? copy.train(arrivingTrainNumber) : null;
  const stationLabel = copy.station(stationCode);
  const recommendedTrain = "recommendedTrain" in verdict ? verdict.recommendedTrain : undefined;
  const topAlt =
    (recommendedTrain
      ? alternatives.find((alt) => alt.trainNumber === recommendedTrain)
      : undefined) ?? alternatives[0];

  let nextTrainLine: string;
  if (state === "MADE") {
    nextTrainLine = copy.noBackupNeeded;
  } else if (topAlt) {
    const depTime = hhmmIst(topAlt.departure);
    const nextTrain = copy.train(topAlt.trainNumber);
    nextTrainLine =
      topAlt.makeProbability >= SAFE_MAKE_PROBABILITY
        ? copy.safeTrain(nextTrain, depTime)
        : copy.riskyTrain(nextTrain, depTime);
  } else {
    nextTrainLine = copy.noSafeTrain;
  }

  return {
    text: [
      copy.intro,
      copy.states[state](stationLabel, arrivingTrain),
      nextTrainLine,
      copy.closing,
    ].join(" "),
    language,
    pollyLanguageCode: POLLY_LANGUAGE_CODE[language],
  };
}
