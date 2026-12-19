/**
 * Station search for the trip form: GET /stations, with answers kept for the session so typing
 * back over a word costs nothing. Also remembers each picked station's name, so a code chosen in
 * one field (CNB) reads as "Kanpur Central" wherever the form shows it.
 */
import type { StationSuggestion } from "@fogmode/contracts";
import { useEffect, useState } from "react";
import { api } from "./api";
import { loadStations, searchStations as searchDirectoryStations } from "./railway-directory";

/** Wait this long after the last keystroke before asking the API. */
export const SEARCH_DEBOUNCE_MS = 250;
const MAX_CACHED_QUERIES = 200;

const answers = new Map<string, StationSuggestion[]>();
const names = new Map<string, string>();

/** The cache key: case, spacing and punctuation don't change the answer. */
const keyOf = (query: string) =>
  query
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function rememberStation(station: StationSuggestion): void {
  names.set(station.code, station.name);
}

export function stationName(code: string): string | undefined {
  return names.get(code);
}

/** "Kanpur Central (CNB)" once the name is known, else the code. */
export function stationLabel(code: string): string {
  const name = names.get(code);
  return name ? `${name} (${code})` : code;
}

export async function searchStations(
  query: string,
  signal?: AbortSignal,
): Promise<StationSuggestion[]> {
  const key = keyOf(query);
  if (!key) return [];
  const cached = answers.get(key);
  if (cached) return cached;
  let stations: StationSuggestion[];
  try {
    ({ stations } = await api.searchStations(query, signal));
  } catch (error) {
    if (signal?.aborted) throw error;
    // The API is down: answer from the bundled directory, but don't keep that answer.
    const directory = await loadStations();
    const fallback = searchDirectoryStations(directory, query, 10).map((entry) => ({
      code: entry.code,
      name: entry.name,
    }));
    for (const station of fallback) rememberStation(station);
    return fallback;
  }
  for (const station of stations) rememberStation(station);
  if (answers.size >= MAX_CACHED_QUERIES) {
    const oldest = answers.keys().next().value;
    if (oldest !== undefined) answers.delete(oldest);
  }
  answers.set(key, stations);
  return stations;
}

/** `value`, once it has stopped changing for `delayMs`. */
export function useDebouncedValue<T>(value: T, delayMs = SEARCH_DEBOUNCE_MS): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}
