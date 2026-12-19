/**
 * The station list behind GET /stations, loaded once per Lambda container and kept in memory.
 *
 * Where it comes from, in order: memory; the copy saved in S3 if under a week old; RailRadar's
 * list (one call, then saved to S3 for every other container); an older S3 copy if RailRadar
 * fails; the built-in major stations if there is nothing else. After a failure it waits 15
 * minutes before asking RailRadar again, so a RailRadar outage never eats the quota.
 */
import { logger } from "../lib/observability";
import type { RailRadarClient } from "../railradar/client";
import type { SavedStationList, StationListStore } from "../storage/stations";
import { parseStationList, type Station, StationIndex } from "./catalog";
import { MAJOR_CODES, MAJOR_STATIONS, STATION_ALIASES } from "./major";

export const LIST_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** A good list is re-checked against S3 this often, so a long-lived container picks up refreshes. */
export const MEMORY_MS = 6 * 60 * 60_000;
export const RETRY_AFTER_FAILURE_MS = 15 * 60_000;
/** Fewer stations than this means RailRadar sent something other than its full list. */
export const MIN_STATIONS = 1000;

export type StationListSource = "memory" | "s3" | "railradar" | "stale" | "builtin";

export interface StationDirectoryDeps {
  store: Pick<StationListStore, "get" | "put">;
  railRadar: () => Promise<Pick<RailRadarClient, "getStationList">>;
  clock?: () => Date;
}

export class StationDirectory {
  private loaded?: { index: StationIndex; until: number; source: StationListSource };
  private loading?: Promise<StationIndex>;
  private readonly clock: () => Date;

  constructor(private readonly deps: StationDirectoryDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  /** Where the list in memory came from; for tests and logs. */
  get source(): StationListSource | undefined {
    return this.loaded?.source;
  }

  async search(query: string, limit?: number) {
    return (await this.index()).search(query, limit);
  }

  private async index(): Promise<StationIndex> {
    if (this.loaded && this.clock().getTime() < this.loaded.until) return this.loaded.index;
    // Concurrent requests share one load.
    this.loading ??= this.load().finally(() => {
      this.loading = undefined;
    });
    return this.loading;
  }

  private async load(): Promise<StationIndex> {
    const now = this.clock().getTime();
    const saved = await this.deps.store.get().catch((error: unknown) => {
      logger.warn("Couldn't read the saved station list", { error });
      return undefined;
    });
    if (saved && now - Date.parse(saved.fetchedAt) < LIST_MAX_AGE_MS) {
      return this.keep(saved.stations, "s3", now + MEMORY_MS);
    }

    try {
      const fresh = await this.fetch();
      await this.deps.store.put(fresh).catch((error: unknown) => {
        logger.warn("Couldn't save the station list", { error });
      });
      logger.info("Station list refreshed from RailRadar", { stations: fresh.stations.length });
      return this.keep(fresh.stations, "railradar", now + MEMORY_MS);
    } catch (error) {
      logger.warn("Couldn't fetch the station list from RailRadar", { error });
      const retryAt = now + RETRY_AFTER_FAILURE_MS;
      if (saved && saved.stations.length > 0) return this.keep(saved.stations, "stale", retryAt);
      return this.keep(MAJOR_STATIONS, "builtin", retryAt);
    }
  }

  private async fetch(): Promise<SavedStationList> {
    const client = await this.deps.railRadar();
    const stations = parseStationList(await client.getStationList());
    if (stations.length < MIN_STATIONS) {
      throw new Error(`RailRadar's station list had only ${stations.length} stations`);
    }
    return { fetchedAt: this.clock().toISOString(), stations };
  }

  private keep(
    stations: readonly Station[],
    source: StationListSource,
    until: number,
  ): StationIndex {
    const index = new StationIndex(stations, MAJOR_CODES, STATION_ALIASES);
    this.loaded = { index, until, source };
    return index;
  }
}
