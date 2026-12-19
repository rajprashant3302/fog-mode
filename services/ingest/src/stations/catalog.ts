/**
 * Every station's code and name, and the search behind GET /stations. Pure: no I/O.
 *
 * Ranking, best first: the exact code, the exact name, a code that starts with the query, a name
 * whose words start with each word typed ("kanpur", or "kan cen" for Kanpur Central), then a name
 * that contains it. Major stations get a lift of one and a half places; then active before
 * closed, shorter names, and the list's own order. So "delhi" gives New Delhi, Delhi Junction,
 * then Delhi Sarai Rohilla.
 *
 * Spelling slips still find the station: free places after those go to close matches, names a
 * typo or two away ("kanpru", "dehli", "varansi"), flagged `closeMatch` and ranked by how close.
 * Older names people still type ("Bombay", "Madras", "Allahabad") are searched like the real ones.
 */
import type { StationSuggestion } from "@fogmode/contracts";

export interface Station {
  code: string;
  name: string;
  /** RailRadar lists stations still in use first; the rest are closed or renamed. */
  active: boolean;
}

/** The same rule trip legs are validated with. */
export const STATION_CODE = /^[A-Z0-9]{1,10}$/;
export const MAX_SEARCH_LENGTH = 50;
export const DEFAULT_SEARCH_LIMIT = 8;
export const MAX_SEARCH_LIMIT = 20;
/** Close matches shown when some stations match exactly; with none, they fill the list. */
export const MAX_CLOSE_WITH_EXACT = 3;

/** Lower case, accents and punctuation dropped, single spaces: "Pt. Deen  Dayal" -> "pt deen dayal". */
export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Stations from a RailRadar lookup body. Accepts both list endpoints: /lookup/stations/compressed
 * ("CODE|Name" lines in one string) and /lookup/stations ({ CODE: "Name" }). `meta.activeStationCount`
 * says how many of the first entries are in use; without it, all are. Bad entries are skipped and
 * repeated codes keep their first name.
 */
export function parseStationList(body: Record<string, unknown>): Station[] {
  const data = body.data;
  let pairs: [string, unknown][] = [];
  if (typeof data === "string") {
    pairs = data.split(/\r?\n/).map((line) => {
      const bar = line.indexOf("|");
      return bar < 0 ? ["", ""] : [line.slice(0, bar), line.slice(bar + 1)];
    });
  } else if (Array.isArray(data)) {
    pairs = data.map((item) =>
      typeof item === "object" && item !== null && "code" in item && "name" in item
        ? [String(item.code), item.name]
        : ["", ""],
    );
  } else if (typeof data === "object" && data !== null) {
    pairs = Object.entries(data);
  }

  const meta = body.meta;
  const activeCount =
    typeof meta === "object" && meta !== null && "activeStationCount" in meta
      ? Number(meta.activeStationCount)
      : Number.NaN;

  const seen = new Set<string>();
  const stations: Station[] = [];
  pairs.forEach(([rawCode, rawName], position) => {
    const code = rawCode.trim().toUpperCase();
    const name = typeof rawName === "string" ? rawName.trim().replace(/\s+/g, " ") : "";
    if (!STATION_CODE.test(code) || !name || seen.has(code)) return;
    seen.add(code);
    stations.push({
      code,
      name,
      active: Number.isFinite(activeCount) ? position < activeCount : true,
    });
  });
  return stations;
}

interface Entry {
  station: Station;
  code: string;
  /** The station's name, then any older names, normalized. */
  names: string[];
  words: string[];
  /** Each name without spaces, so "newdelhi" finds New Delhi. */
  squashed: string[];
  major: boolean;
  order: number;
}

const MAJOR_LIFT = 1.5;

export class StationIndex {
  private readonly entries: Entry[];

  constructor(
    stations: readonly Station[],
    /** Codes of the busiest stations, ranked higher on a tie. */
    majorCodes: ReadonlySet<string> = new Set(),
    /** Other names by code, such as "Bombay" for CSMT. */
    aliases: ReadonlyMap<string, readonly string[]> = new Map(),
  ) {
    this.entries = stations.map((station, order) => {
      const names = [station.name, ...(aliases.get(station.code) ?? [])].map(normalize);
      return {
        station,
        code: station.code.toLowerCase(),
        names,
        words: [...new Set(names.flatMap((name) => name.split(" ")))],
        squashed: names.map((name) => name.replace(/ /g, "")),
        major: majorCodes.has(station.code),
        order,
      };
    });
  }

  get size(): number {
    return this.entries.length;
  }

  /** Best matches first; empty for a query with no letters or digits. */
  search(query: string, limit = DEFAULT_SEARCH_LIMIT): StationSuggestion[] {
    const q = normalize(query);
    if (!q) return [];
    const tokens = q.split(" ");
    const squashed = q.replace(/ /g, "");
    const oneWord = tokens.length === 1;

    const max = Math.max(1, Math.min(limit, MAX_SEARCH_LIMIT));

    const exact: Scored[] = [];
    const others: Entry[] = [];
    for (const entry of this.entries) {
      const tier = matchTier(entry, q, tokens, squashed, oneWord);
      if (tier === null) others.push(entry);
      else exact.push({ entry, score: tier - (entry.major ? MAJOR_LIFT : 0) });
    }
    const found: StationSuggestion[] = exact
      .sort(byScore)
      .slice(0, max)
      .map(({ entry }) => ({ code: entry.station.code, name: entry.station.name }));

    const room = Math.min(max - found.length, found.length > 0 ? MAX_CLOSE_WITH_EXACT : max);
    if (room <= 0) return found;
    const close: (Scored & { whole: number })[] = [];
    for (const entry of others) {
      const typos = typosAway(entry, tokens, squashed);
      if (typos === Number.POSITIVE_INFINITY) continue;
      // On a tie, the name nearest the whole query: "calcuta" is Calcutta itself, not Calcutta Sealdah.
      const whole = Math.min(...entry.squashed.map((name) => editDistance(squashed, name)));
      close.push({ entry, score: typos, whole });
    }
    return found.concat(
      close
        .sort(
          (a, b) =>
            a.score - b.score ||
            Number(b.entry.major) - Number(a.entry.major) ||
            a.whole - b.whole ||
            byScore(a, b),
        )
        .slice(0, room)
        .map(({ entry }) => ({
          code: entry.station.code,
          name: entry.station.name,
          closeMatch: true,
        })),
    );
  }
}

interface Scored {
  entry: Entry;
  score: number;
}

function byScore(a: Scored, b: Scored): number {
  return (
    a.score - b.score ||
    Number(b.entry.station.active) - Number(a.entry.station.active) ||
    a.entry.station.name.length - b.entry.station.name.length ||
    a.entry.order - b.entry.order
  );
}

function matchTier(
  entry: Entry,
  q: string,
  tokens: readonly string[],
  squashed: string,
  oneWord: boolean,
): number | null {
  if (oneWord && entry.code === q) return 0;
  if (entry.names.includes(q)) return 1;
  if (oneWord && entry.code.startsWith(q)) return 2;
  if (tokens.every((token) => entry.words.some((word) => word.startsWith(token)))) return 3;
  if (squashed.length >= 3 && entry.squashed.some((name) => name.includes(squashed))) return 4;
  return null;
}

/** Typos forgiven in a word typed: none up to four letters (too many names are that close), one up to seven, then two. */
export function allowedTypos(length: number): number {
  return length <= 4 ? 0 : length <= 7 ? 1 : 2;
}

/**
 * How many typos the query is from the station's name, or Infinity when too many. Each word typed
 * is held against the start of the name's nearest word, and the whole query without spaces against
 * the start of the name, so "new dlehi", "newdehli" and "kan pur" all count.
 */
function typosAway(entry: Entry, tokens: readonly string[], squashed: string): number {
  let byWord = 0;
  for (const token of tokens) {
    const allowed = allowedTypos(token.length);
    let best = Number.POSITIVE_INFINITY;
    for (const word of entry.words) {
      best = Math.min(best, prefixDistance(token, word, allowed));
      if (best === 0) break;
    }
    byWord += best;
    if (byWord === Number.POSITIVE_INFINITY) break;
  }
  const allowed = allowedTypos(squashed.length);
  return Math.min(byWord, ...entry.squashed.map((name) => prefixDistance(squashed, name, allowed)));
}

/**
 * The fewest edits (add, drop or change a letter, or swap two side by side) that turn `typed` into
 * the start of `target`, or Infinity when more than `max`. "kanpru" is 1 from "kanpur central".
 * Stops at the first row past `max`, so most names cost two rows.
 */
export function prefixDistance(typed: string, target: string, max: number): number {
  return distance(typed, target, max, true);
}

/** The same count against all of `target`. */
export function editDistance(typed: string, target: string): number {
  return distance(typed, target, Number.POSITIVE_INFINITY, false);
}

function distance(typed: string, target: string, max: number, prefix: boolean): number {
  const m = typed.length;
  // A start longer than m + max is already more than max edits away.
  const n = prefix ? Math.min(target.length, m + max) : target.length;
  let twoBack: number[] = [];
  let previous = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const row = [i];
    let rowBest = i;
    for (let j = 1; j <= n; j++) {
      const change = typed[i - 1] === target[j - 1] ? 0 : 1;
      let d = Math.min(
        (previous[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + change,
      );
      if (i > 1 && j > 1 && typed[i - 1] === target[j - 2] && typed[i - 2] === target[j - 1]) {
        d = Math.min(d, (twoBack[j - 2] ?? 0) + 1);
      }
      row.push(d);
      rowBest = Math.min(rowBest, d);
    }
    if (rowBest > max) return Number.POSITIVE_INFINITY;
    twoBack = previous;
    previous = row;
  }
  const best = prefix ? Math.min(...previous) : (previous[n] ?? m);
  return best <= max ? best : Number.POSITIVE_INFINITY;
}
