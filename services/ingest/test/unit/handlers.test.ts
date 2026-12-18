/** Every handler in src/handlers must load and export `handler`, as template.yaml expects. */
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const handlersDir = new URL("../../src/handlers/", import.meta.url);
const handlerFiles = readdirSync(handlersDir).filter((file) => file.endsWith(".ts"));

describe("handlers", () => {
  it("exist", () => {
    expect(handlerFiles.sort()).toEqual(["poller.ts", "replayer.ts", "ticker.ts", "trips-api.ts"]);
  });

  it.each(handlerFiles)("%s exports a handler", async (file) => {
    const module = (await import(new URL(file, handlersDir).href)) as { handler?: unknown };
    expect(typeof module.handler).toBe("function");
  });
});
