import type { ApiErrorBody, StationSearchResponse } from "@fogmode/contracts";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it, vi } from "vitest";
import { createRouter } from "../../src/handlers/trips-api";
import { RailRadarError } from "../../src/railradar/errors";
import {
  allowedTypos,
  editDistance,
  MAX_CLOSE_WITH_EXACT,
  MAX_SEARCH_LIMIT,
  normalize,
  parseStationList,
  prefixDistance,
  type Station,
  StationIndex,
} from "../../src/stations/catalog";
import {
  LIST_MAX_AGE_MS,
  MEMORY_MS,
  MIN_STATIONS,
  RETRY_AFTER_FAILURE_MS,
  StationDirectory,
} from "../../src/stations/directory";
import { MAJOR_CODES, STATION_ALIASES } from "../../src/stations/major";
import type { SavedStationList } from "../../src/storage/stations";

const station = (code: string, name: string, active = true): Station => ({ code, name, active });

const STATIONS: Station[] = [
  station("KNPR", "Kanpur Anwarganj"),
  station("CPA", "Kanpur Bridge Left Bank"),
  station("CNB", "Kanpur Central"),
  station("DLI", "Delhi Junction"),
  station("DEC", "Delhi Cantt"),
  station("NDLS", "New Delhi"),
  station("DEE", "Delhi Sarai Rohilla"),
  station("R", "Raipur Junction"),
  station("RE", "Rewari Junction"),
  station("DDU", "Pt. Deen Dayal Upadhyaya Junction"),
  station("MGS", "Mughal Sarai Junction", false),
  station("BSB", "Varanasi Junction"),
  station("BSBS", "Banaras"),
];

const codes = (results: { code: string }[]) => results.map((s) => s.code);

describe("parseStationList", () => {
  it("reads the compressed list, marking stations past activeStationCount as closed", () => {
    const stations = parseStationList({
      data: "NDLS|New Delhi\r\ncnb| Kanpur  Central \nbad line\nTOO-LONG-CODE1|X\nNDLS|Duplicate\nMGS|Mughal Sarai Jn",
      meta: { activeStationCount: 2 },
    });
    expect(stations).toEqual([
      station("NDLS", "New Delhi"),
      station("CNB", "Kanpur Central"),
      station("MGS", "Mughal Sarai Jn", false),
    ]);
  });

  it("reads the dictionary list and arrays of objects, all active without meta", () => {
    expect(parseStationList({ data: { NDLS: "New Delhi", CNB: "Kanpur Central" } })).toEqual([
      station("NDLS", "New Delhi"),
      station("CNB", "Kanpur Central"),
    ]);
    expect(
      parseStationList({ data: [{ code: "BSB", name: "Varanasi Jn" }, { code: "" }] }),
    ).toEqual([station("BSB", "Varanasi Jn")]);
  });

  it("returns nothing for a body without data", () => {
    expect(parseStationList({ success: false })).toEqual([]);
  });
});

describe("StationIndex.search", () => {
  const index = new StationIndex(STATIONS, MAJOR_CODES);

  it("puts the exact code first", () => {
    expect(codes(index.search("cnb"))[0]).toBe("CNB");
    expect(codes(index.search("R"))[0]).toBe("R");
    expect(codes(index.search("BSB"))).toEqual(["BSB", "BSBS"]);
  });

  it("lifts major stations among names that start alike", () => {
    expect(codes(index.search("kanpur"))).toEqual(["CNB", "KNPR", "CPA"]);
  });

  it("shows the big Delhi stations first for 'delhi', shortest name first", () => {
    expect(codes(index.search("delhi")).slice(0, 3)).toEqual(["NDLS", "DLI", "DEE"]);
  });

  it("matches the start of each word typed, in any order", () => {
    expect(codes(index.search("kan cen"))).toEqual(["CNB"]);
    expect(codes(index.search("junction deen"))).toEqual(["DDU"]);
  });

  it("finds a name typed without spaces or punctuation, and a part of a name", () => {
    expect(codes(index.search("newdelhi"))).toEqual(["NDLS"]);
    expect(codes(index.search("Pt. Deen"))).toEqual(["DDU"]);
    expect(codes(index.search("rohilla"))).toEqual(["DEE"]);
  });

  it("ranks closed stations after open ones", () => {
    expect(codes(index.search("sarai"))).toEqual(["DEE", "MGS"]);
  });

  it("returns nothing for blank or punctuation-only queries, or no match", () => {
    expect(index.search("")).toEqual([]);
    expect(index.search(" .- ")).toEqual([]);
    expect(index.search("zzzz")).toEqual([]);
  });

  it("keeps to the limit, and never past the maximum", () => {
    const many = new StationIndex(
      Array.from({ length: 40 }, (_, i) => station(`A${i}`, `Alpha ${i}`)),
    );
    expect(many.search("alpha", 3)).toHaveLength(3);
    expect(many.search("alpha", 500)).toHaveLength(MAX_SEARCH_LIMIT);
    expect(many.search("alpha", 0)).toHaveLength(1);
  });

  it("normalizes accents, case and punctuation", () => {
    expect(normalize("  Pt.  Déen-Dayal ")).toBe("pt deen dayal");
  });
});

describe("StationIndex.search with typos", () => {
  const index = new StationIndex(STATIONS, MAJOR_CODES, STATION_ALIASES);
  const close = (query: string) =>
    index.search(query).map((s) => `${s.code}${s.closeMatch ? "~" : ""}`);

  it("still finds the station when a letter is swapped, missing, extra or wrong", () => {
    expect(close("kanpru")).toEqual(["CNB~", "KNPR~", "CPA~"]);
    expect(close("dehli")[0]).toBe("NDLS~");
    expect(close("varansi")).toEqual(["BSB~"]);
    expect(close("vaaranasi")).toEqual(["BSB~"]);
    expect(close("rohila")).toEqual(["DEE~"]);
  });

  it("forgives each word typed, and the words run together", () => {
    expect(close("new dlehi")).toEqual(["NDLS~"]);
    expect(close("newdehli")).toEqual(["NDLS~"]);
    expect(close("kanpur centarl")).toEqual(["CNB~"]);
  });

  it("puts exact matches first and adds a few close ones after them", () => {
    const patna = new StationIndex([station("PTN", "Patan"), station("PNBE", "Patna Junction")]);
    expect(patna.search("patan")).toEqual([
      { code: "PTN", name: "Patan" },
      { code: "PNBE", name: "Patna Junction", closeMatch: true },
    ]);

    const many = new StationIndex([
      station("A", "Alpha"),
      ...Array.from({ length: 6 }, (_, i) => station(`B${i}`, `Alpah ${i}`)),
    ]);
    const results = many.search("alpha");
    expect(results[0]).toEqual({ code: "A", name: "Alpha" });
    expect(results.filter((s) => s.closeMatch)).toHaveLength(MAX_CLOSE_WITH_EXACT);
  });

  it("leaves exact matches unflagged and short words unforgiven", () => {
    expect(index.search("kanpur").every((s) => s.closeMatch === undefined)).toBe(true);
    expect(index.search("dlhi")).toEqual([]);
    expect(index.search("qwerty")).toEqual([]);
  });

  it("knows the older names people still type", () => {
    expect(codes(index.search("benares"))).toEqual(["BSB"]);
    expect(codes(index.search("mughal sarai"))).toEqual(["DDU", "MGS"]);
    expect(close("mughalsarie")[0]).toBe("DDU~");
  });

  it("counts edits from the start of a name, or the whole of it", () => {
    expect(prefixDistance("kanpru", "kanpur central", 1)).toBe(1);
    expect(prefixDistance("dehli", "delhi", 1)).toBe(1);
    expect(prefixDistance("kanpu", "kanpur", 0)).toBe(0);
    expect(prefixDistance("patna", "howrah", 2)).toBe(Number.POSITIVE_INFINITY);
    expect(editDistance("calcuta", "calcutta")).toBe(1);
    expect(editDistance("calcuta", "calcuttasealdah")).toBe(8);
    expect([4, 5, 7, 8].map(allowedTypos)).toEqual([0, 1, 1, 2]);
  });
});

/** A RailRadar list big enough to be believed, with the test stations first. */
function railRadarList(): Record<string, unknown> {
  const filler = Array.from({ length: MIN_STATIONS }, (_, i) => `F${i}|Filler ${i}`);
  return {
    data: [...STATIONS.map((s) => `${s.code}|${s.name}`), ...filler].join("\n"),
    meta: { activeStationCount: MIN_STATIONS + STATIONS.length },
  };
}

function setupDirectory(saved?: SavedStationList, fetchResult?: () => Promise<unknown>) {
  let now = new Date("2026-12-19T10:00:00Z");
  const store = {
    get: vi.fn(async () => saved),
    put: vi.fn(async (list: SavedStationList) => {
      saved = list;
    }),
  };
  const getStationList = vi.fn(
    fetchResult ?? (async () => railRadarList()),
  ) as unknown as () => Promise<Record<string, unknown>>;
  const directory = new StationDirectory({
    store,
    railRadar: async () => ({ getStationList }),
    clock: () => now,
  });
  return {
    directory,
    store,
    getStationList: getStationList as unknown as ReturnType<typeof vi.fn>,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    savedAt: (ageMs: number): SavedStationList => ({
      fetchedAt: new Date(now.getTime() - ageMs).toISOString(),
      stations: STATIONS,
    }),
  };
}

describe("StationDirectory", () => {
  it("uses a recent copy from S3 without calling RailRadar", async () => {
    const recent = {
      fetchedAt: new Date("2026-12-18T10:00:00Z").toISOString(),
      stations: STATIONS,
    };
    const { directory, getStationList } = setupDirectory(recent);
    expect(codes(await directory.search("cnb"))[0]).toBe("CNB");
    expect(directory.source).toBe("s3");
    expect(getStationList).not.toHaveBeenCalled();
  });

  it("refreshes an old copy from RailRadar and saves it for other containers", async () => {
    const old = {
      fetchedAt: new Date(Date.parse("2026-12-19T10:00:00Z") - LIST_MAX_AGE_MS - 1).toISOString(),
      stations: [station("XX", "Old Only")],
    };
    const { directory, store, getStationList } = setupDirectory(old);
    expect(codes(await directory.search("kanpur"))).toEqual(["CNB", "KNPR", "CPA"]);
    expect(directory.source).toBe("railradar");
    expect(getStationList).toHaveBeenCalledTimes(1);
    expect(store.put).toHaveBeenCalledTimes(1);
    expect(store.put.mock.calls[0]?.[0].stations.length).toBe(MIN_STATIONS + STATIONS.length);
  });

  it("keeps an old copy when RailRadar fails, and waits before asking again", async () => {
    const failing = async () => {
      throw new RailRadarError({ code: "HTTP_503", httpStatus: 503, message: "down" });
    };
    const old = {
      fetchedAt: new Date("2026-12-01T10:00:00Z").toISOString(),
      stations: STATIONS,
    };
    const { directory, getStationList, advance } = setupDirectory(old, failing);
    expect(codes(await directory.search("cnb"))[0]).toBe("CNB");
    expect(directory.source).toBe("stale");

    advance(RETRY_AFTER_FAILURE_MS - 1000);
    await directory.search("bsb");
    expect(getStationList).toHaveBeenCalledTimes(1);

    advance(2000);
    await directory.search("bsb");
    expect(getStationList).toHaveBeenCalledTimes(2);
  });

  it("falls back to the major stations when there is no list at all", async () => {
    const { directory } = setupDirectory(undefined, async () => ({ data: "CNB|Kanpur Central" }));
    expect(codes(await directory.search("kanpur"))).toEqual(["CNB"]);
    expect(codes(await directory.search("new delhi"))).toEqual(["NDLS"]);
    expect(directory.source).toBe("builtin");
  });

  it("shares one load between searches that arrive together", async () => {
    const { directory, store, getStationList } = setupDirectory();
    await Promise.all([directory.search("cnb"), directory.search("ndls"), directory.search("r")]);
    expect(store.get).toHaveBeenCalledTimes(1);
    expect(getStationList).toHaveBeenCalledTimes(1);
  });

  it("re-reads S3 after a while, so a long-lived container sees refreshes", async () => {
    const { directory, store, advance, savedAt } = setupDirectory();
    await directory.search("cnb");
    expect(directory.source).toBe("railradar");
    store.get.mockResolvedValue(savedAt(0));
    advance(MEMORY_MS + 1);
    await directory.search("cnb");
    expect(directory.source).toBe("s3");
    expect(store.get).toHaveBeenCalledTimes(2);
  });
});

describe("GET /stations", () => {
  const { directory } = setupDirectory({
    fetchedAt: new Date("2026-12-19T09:00:00Z").toISOString(),
    stations: STATIONS,
  });
  const route = createRouter(
    () => {
      throw new Error("a station search must not build the trips service");
    },
    () => directory,
  );
  const get = (query?: Record<string, string>) =>
    route({
      routeKey: "GET /stations",
      queryStringParameters: query,
    } as unknown as APIGatewayProxyEventV2);

  it("answers with suggestions that may be cached", async () => {
    const result = await get({ q: " Kanpur ", limit: "2" });
    expect(result.statusCode).toBe(200);
    expect(result.headers?.["cache-control"]).toBe("public, max-age=3600");
    expect(JSON.parse(result.body ?? "{}") as StationSearchResponse).toEqual({
      stations: [
        { code: "CNB", name: "Kanpur Central" },
        { code: "KNPR", name: "Kanpur Anwarganj" },
      ],
    });
  });

  it("answers an unmatched search with an empty list", async () => {
    const result = await get({ q: "zzzz" });
    expect(JSON.parse(result.body ?? "{}")).toEqual({ stations: [] });
  });

  it.each([
    [undefined, "q"],
    [{ q: "   " }, "q"],
    [{ q: "x".repeat(51) }, "q"],
    [{ q: "cnb", limit: "0" }, "limit"],
    [{ q: "cnb", limit: "21" }, "limit"],
    [{ q: "cnb", limit: "five" }, "limit"],
  ])("rejects %j, naming the field", async (query, field) => {
    const result = await get(query);
    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body ?? "{}") as ApiErrorBody;
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.field).toBe(field);
  });
});
