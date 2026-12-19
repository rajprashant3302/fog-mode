/** Every handler in src/handlers must load and export `handler`, as Terraform's index.handler expects. */
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const handlersDir = new URL("../../src/handlers/", import.meta.url);
const handlerFiles = readdirSync(handlersDir).filter((file) => file.endsWith(".ts"));

describe("handlers", () => {
  it("exist", () => {
    expect(handlerFiles.sort()).toEqual(["poller.ts", "replayer.ts", "ticker.ts", "trips-api.ts"]);
  });

  // The first import loads the AWS SDK, which is slow on a cold machine.
  it.each(handlerFiles)(
    "%s exports a handler",
    async (file) => {
      const module = (await import(new URL(file, handlersDir).href)) as { handler?: unknown };
      expect(typeof module.handler).toBe("function");
    },
    30_000,
  );
});
