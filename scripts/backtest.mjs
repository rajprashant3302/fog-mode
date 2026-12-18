// Replays N simulated trips through the Fog Mode engine vs the naive "> 30 min" rule.
// Usage: node scripts/backtest.mjs [60|final] [count]
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const mode = process.argv[2] === "final" ? "final" : "initial";
const countArg = Number(
  process.argv[mode === "final" ? 3 : 2] ?? (mode === "final" ? "120" : "60"),
);
const count =
  Number.isFinite(countArg) && countArg > 0 ? Math.floor(countArg) : mode === "final" ? 120 : 60;

const bundled = await build({
  entryPoints: [path.join(root, "services/engine/src/backtest/run.ts")],
  bundle: true,
  write: false,
  platform: "node",
  target: "node22",
  format: "esm",
  logLevel: "warning",
});

const code = bundled.outputFiles[0]?.text;
if (!code) throw new Error("Failed to bundle backtest");

const modUrl = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
const { generateBacktestTrips, generateFinalBacktestTrips, runBacktest, formatBacktestReport } =
  await import(modUrl);

const commitHash = execSync("git rev-parse --short HEAD", { cwd: root, encoding: "utf8" }).trim();
const seed = mode === "final" ? "backtest-final-2026-12-23" : "backtest-heldout-2026-12-22";
const trips =
  mode === "final" ? generateFinalBacktestTrips(count, seed) : generateBacktestTrips(count, seed);
const summary = runBacktest(trips);
console.log(
  formatBacktestReport(summary, {
    seed,
    commitHash,
    label: "simulated data, not real-world accuracy",
  }),
);
