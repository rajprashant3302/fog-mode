/**
 * Station and train name lookup for spoken PA-style voice call announcements, backed by the
 * open-source `datameet/railways` CC0 dataset bundled in `web/src/data/`.
 */
import rawStations from "../../../../web/src/data/stations.json";
import rawTrains from "../../../../web/src/data/trains.json";

type RawStation = [code: string, name: string];
type RawTrain = [number: string, name: string, fromCode: string, toCode: string];

const ABBREVIATIONS: Record<string, string> = {
  JN: "Junction",
  JUNC: "Junction",
  CANTT: "Cantonment",
  CANT: "Cantonment",
  TERM: "Terminal",
  TML: "Terminal",
  RD: "Road",
  SF: "Superfast",
  EXP: "Express",
  PASS: "Passenger",
  SPL: "Special",
  MEMU: "MEMU",
  DEMU: "DEMU",
  EMU: "EMU",
  CSMT: "CSMT",
  SMVT: "SMVT",
  LTT: "LTT",
  MMCT: "Mumbai Central",
  H: "Hazrat",
};

/**
 * Clean dataset display names for TTS: Title-Case ALL-CAPS entries (so TTS won't spell words
 * letter by letter) and expand common Indian Railways abbreviations like "JN" -> "Junction".
 */
const KEEP_CAPS = new Set(["CSMT", "SMVT", "LTT", "MEMU", "DEMU", "EMU", "DMU"]);

export function formatSpokenName(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((word) => {
      const upper = word.toUpperCase();
      if (ABBREVIATIONS[upper]) return ABBREVIATIONS[upper];
      if (KEEP_CAPS.has(upper)) return upper;
      if (word === upper && /^[A-Z]{2,}$/.test(word)) {
        return upper.charAt(0) + upper.slice(1).toLowerCase();
      }
      return word;
    })
    .join(" ");
}

const STATION_NAMES = new Map<string, string>();
for (const [code, name] of rawStations as RawStation[]) {
  const key = code.trim().toUpperCase();
  const formatted = formatSpokenName(name);
  if (key && formatted && !STATION_NAMES.has(key)) {
    STATION_NAMES.set(key, formatted);
  }
}

const TRAIN_NAMES = new Map<string, string>();
for (const [trainNumber, name] of rawTrains as RawTrain[]) {
  const key = trainNumber.trim().toUpperCase();
  const formatted = formatSpokenName(name);
  if (key && formatted && !TRAIN_NAMES.has(key)) {
    TRAIN_NAMES.set(key, formatted);
  }
}

/** Space out alphanumeric codes/numbers so TTS speaks them character-by-character ("C N B", "5 4 3 2 1"). */
export function speakSpaced(identifier: string): string {
  return identifier.trim().toUpperCase().replace(/\s+/g, "").split("").join(" ");
}

export function lookupStationName(code: string): string | undefined {
  return STATION_NAMES.get(code.trim().toUpperCase());
}

export function lookupTrainName(trainNumber: string): string | undefined {
  return TRAIN_NAMES.get(trainNumber.trim().toUpperCase());
}
