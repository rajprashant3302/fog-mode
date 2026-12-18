/**
 * What the engine knows about change stations. The JSON files are imported, not read from disk,
 * so esbuild bundles them into the Lambda.
 */
import defaultsJson from "./profiles/defaults.json";

export interface StationDefaults {
  fallbackTransferMinutes: { maxPlatforms: number | null; minutes: number }[];
  unknownPlatformCountMinutes: number;
  fallbackSpread: number;
}

/** Layout of one change station. Settle the fields once the first profile is measured. */
export type StationProfile = Record<string, unknown>;

export const STATION_DEFAULTS: StationDefaults = defaultsJson;

/**
 * Measured stations by code. Add one import per profile file, for example:
 *   import ndls from "./profiles/NDLS.json";
 *   const PROFILES = { NDLS: ndls };
 */
const PROFILES: Readonly<Record<string, StationProfile>> = {};

export function stationProfile(code: string): StationProfile | undefined {
  return PROFILES[code.toUpperCase()];
}
