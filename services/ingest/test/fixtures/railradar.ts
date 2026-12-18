/** Fake RailRadar responses, shaped like the examples in RailRadar's docs. */
import { vi } from "vitest";
import { RailRadarClient } from "../../src/railradar/client";

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const ok = (data: unknown) => json(200, { success: true, data, meta: { traceId: "t" } });

export const fail = (status: number, code: string, details: object = {}) =>
  json(status, { success: false, error: { code, message: code, details } });

export interface StopSpec {
  code: string;
  seq: number;
  day?: number;
  arr?: string;
  dep?: string;
  halt?: boolean;
  actualArr?: string;
  actualDep?: string;
}

export function liveData(options: {
  trainNumber: string;
  startDate: string;
  stops: StopSpec[];
  delayMinutes?: number;
  lastUpdatedAt?: string | null;
  current?: { code: string; seq: number };
  exceptions?: unknown[];
  status?: string;
}) {
  return {
    trainNumber: options.trainNumber,
    startDate: options.startDate,
    lastUpdatedAt: options.lastUpdatedAt ?? null,
    status: options.status ?? "running",
    delayMinutes: options.delayMinutes ?? 0,
    currentLocation: options.current
      ? { stationCode: options.current.code, sequence: options.current.seq, status: "at-station" }
      : undefined,
    route: options.stops.map((stop) => ({
      sequence: stop.seq,
      stationCode: stop.code,
      isHalt: stop.halt ?? true,
      status: stop.actualDep || stop.actualArr ? "departed" : "upcoming",
      scheduledArrival: stop.arr,
      arrivalDay: stop.day ?? 1,
      scheduledDeparture: stop.dep,
      departureDay: stop.day ?? 1,
      actualArrival: stop.actualArr,
      actualDeparture: stop.actualDep,
      provenance: stop.actualDep || stop.actualArr ? "observed" : undefined,
      platform: "2",
    })),
    exceptions: options.exceptions ?? [],
  };
}

/**
 * A RailRadarClient whose fetch answers from a table keyed by path and query, such as
 * "/trains/12001/live?date=2026-12-18". Anything else is a test mistake and fails loudly.
 */
export function fakeRailRadar(responses: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetch = vi.fn(async (url: URL | string) => {
    const parsed = new URL(url);
    const key = `${parsed.pathname.replace(/^\/v1/, "")}${parsed.search}`;
    calls.push(key);
    const respond = responses[key];
    return respond ? respond() : fail(418, `UNEXPECTED_CALL ${key}`);
  });
  const client = new RailRadarClient({
    apiKey: "test-key",
    baseUrl: "https://api.example.test/v1",
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  return { client, calls };
}

export const noSleep = { sleep: async () => {} };
