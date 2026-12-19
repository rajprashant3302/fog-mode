/**
 * Client-side Indian Railways station & train directory from the open-source
 * `datameet/railways` dataset (CC0 Public Domain).
 *
 * Lazy-loaded as split JSON chunks so initial page load stays small while allowing
 * instant search by station code/name and train number/name with zero API keys or CORS issues.
 */

export interface StationEntry {
  code: string;
  name: string;
}

export interface TrainEntry {
  number: string;
  name: string;
  fromCode: string;
  toCode: string;
}

type RawStation = [code: string, name: string];
type RawTrain = [number: string, name: string, fromCode: string, toCode: string];

let stationsCache: Promise<StationEntry[]> | undefined;
let trainsCache: Promise<TrainEntry[]> | undefined;

export function loadStations(): Promise<StationEntry[]> {
  stationsCache ??= import("../data/stations.json").then((mod) =>
    (mod.default as RawStation[]).map(([code, name]) => ({ code, name })),
  );
  return stationsCache;
}

export function loadTrains(): Promise<TrainEntry[]> {
  trainsCache ??= import("../data/trains.json").then((mod) =>
    (mod.default as RawTrain[]).map(([number, name, fromCode, toCode]) => ({
      number,
      name,
      fromCode,
      toCode,
    })),
  );
  return trainsCache;
}

function matchRank(codeOrNumber: string, name: string, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return -1;

  const code = codeOrNumber.toLowerCase();
  const title = name.toLowerCase();

  if (code === q) return 0;
  if (code.startsWith(q)) return 1;
  if (title.startsWith(q)) return 2;
  if (title.split(/[\s-]+/).some((word) => word.startsWith(q))) return 3;
  if (code.includes(q) || title.includes(q)) return 4;
  return -1;
}

export function searchStations(
  stations: readonly StationEntry[],
  query: string,
  limit = 8,
): StationEntry[] {
  const q = query.trim();
  if (!q || stations.length === 0) return [];

  const ranked: { entry: StationEntry; rank: number }[] = [];
  for (const entry of stations) {
    const rank = matchRank(entry.code, entry.name, q);
    if (rank >= 0) ranked.push({ entry, rank });
  }
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.entry.code.length - b.entry.code.length ||
      a.entry.code.localeCompare(b.entry.code),
  );
  return ranked.slice(0, limit).map((item) => item.entry);
}

export function searchTrains(
  trains: readonly TrainEntry[],
  query: string,
  limit = 8,
): TrainEntry[] {
  const q = query.trim();
  if (!q || trains.length === 0) return [];

  const ranked: { entry: TrainEntry; rank: number }[] = [];
  for (const entry of trains) {
    const rank = matchRank(entry.number, entry.name, q);
    if (rank >= 0) ranked.push({ entry, rank });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.entry.number.localeCompare(b.entry.number));
  return ranked.slice(0, limit).map((item) => item.entry);
}

export function findStation(
  stations: readonly StationEntry[],
  code: string,
): StationEntry | undefined {
  const normalized = code.trim().toUpperCase();
  if (!normalized) return undefined;
  return stations.find((station) => station.code === normalized);
}

export function findTrain(
  trains: readonly TrainEntry[],
  trainNumber: string,
): TrainEntry | undefined {
  const normalized = trainNumber.trim().toUpperCase();
  if (!normalized) return undefined;
  return trains.find((train) => train.number === normalized);
}
