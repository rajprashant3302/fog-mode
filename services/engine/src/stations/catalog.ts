/**
 * What the engine knows about change stations. The JSON files are imported, not read from disk,
 * so esbuild bundles them into the Lambda.
 */
import chgJson from "./profiles/CHG.json";
import cnbJson from "./profiles/CNB.json";
import defaultsJson from "./profiles/defaults.json";

export interface StationDefaults {
  fallbackTransferMinutes: { maxPlatforms: number | null; minutes: number }[];
  unknownPlatformCountMinutes: number;
  fallbackSpread: number;
}

/** Layout of one change station. All fields in demo profiles are marked as assumptions. */
export interface StationProfile {
  code: string;
  assumption: boolean;
  assumptionNote: string;
  platformCount: number;
  defaultBridgeMeters: number;
  defaultStairFlights: number;
}

export const STATION_DEFAULTS: StationDefaults = defaultsJson;

/**
 * Demo change stations by code. Add one import per measured station profile, for example:
 *   import ndls from "./profiles/NDLS.json";
 */
const PROFILES: Readonly<Record<string, StationProfile>> = {
  CNB: cnbJson,
  CHG: chgJson,
};

export function stationProfile(code: string): StationProfile | undefined {
  return PROFILES[code.toUpperCase()];
}
