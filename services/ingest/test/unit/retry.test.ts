import { describe, expect, it } from "vitest";
import { RailRadarError } from "../../src/railradar/errors";
import { callWithRetry } from "../../src/resilience/retry";

function flaky(failures: RailRadarError[]) {
  const queue = [...failures];
  const call = async () => {
    call.calls += 1;
    const failure = queue.shift();
    if (failure) throw failure;
    return "ok";
  };
  call.calls = 0;
  return call;
}

const unavailable = () => new RailRadarError({ code: "SERVICE_UNAVAILABLE", httpStatus: 503 });

function recordingSleep() {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => void waits.push(ms) };
}

describe("callWithRetry", () => {
  it("retries transient errors with 1, 2, 4 s backoff", async () => {
    const { waits, sleep } = recordingSleep();
    const call = flaky([unavailable(), unavailable()]);
    await expect(callWithRetry(call, { sleep })).resolves.toBe("ok");
    expect(call.calls).toBe(3);
    expect(waits).toEqual([1000, 2000]);
  });

  it("gives up after the last delay", async () => {
    const { waits, sleep } = recordingSleep();
    const call = flaky([unavailable(), unavailable(), unavailable(), unavailable()]);
    await expect(callWithRetry(call, { sleep })).rejects.toBeInstanceOf(RailRadarError);
    expect(call.calls).toBe(4);
    expect(waits).toEqual([1000, 2000, 4000]);
  });

  it.each([
    ["TOO_MANY_REQUESTS", 429],
    ["DB_SCHEMA_ERROR", 500],
    ["TRAIN_NOT_FOUND", 404],
  ])("does not retry %s", async (code, httpStatus) => {
    const { waits, sleep } = recordingSleep();
    const call = flaky([new RailRadarError({ code, httpStatus })]);
    await expect(callWithRetry(call, { sleep })).rejects.toBeInstanceOf(RailRadarError);
    expect(call.calls).toBe(1);
    expect(waits).toEqual([]);
  });

  it("stops retrying when the wait and another request no longer fit", async () => {
    const { waits, sleep } = recordingSleep();
    const call = flaky([unavailable(), unavailable(), unavailable()]);
    let left = 12_000;
    // Each attempt and each wait uses up its time.
    const timed = async () => {
      left -= 5000;
      return call();
    };
    const tick = async (ms: number) => {
      left -= ms;
      await sleep(ms);
    };
    await expect(
      callWithRetry(timed, { sleep: tick, timeLeftMs: () => left }),
    ).rejects.toBeInstanceOf(RailRadarError);
    // 12 s: attempt (7 left), wait 1 s and attempt (1 left), then no room for a 2 s wait.
    expect(waits).toEqual([1000]);
    expect(call.calls).toBe(2);
  });

  it("does not start a request that cannot finish in time", async () => {
    const call = flaky([]);
    await expect(callWithRetry(call, { timeLeftMs: () => 3000 })).rejects.toMatchObject({
      code: "TIMEOUT",
    });
    expect(call.calls).toBe(0);
  });
});
