// Starts a recorded night replay via the AWS Lambda replayer and prints the verdict URL.
// Usage:
//   npm run replay -- fog-outage --trip-id <tripId> [--outage 2026-12-18T21:30:00+05:30/2026-12-18T22:00:00+05:30] [--no-outage] [--stage dev] [--web-url http://localhost:5173] [--dry-run]
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const scenariosPath = path.join(root, "scripts", "replay-scenarios.json");
const scenarios = JSON.parse(readFileSync(scenariosPath, "utf8"));

const args = process.argv.slice(2);
let scenarioName = "fog-outage";
let tripId = process.env.FOGMODE_TRIP_ID ?? "<your-trip-id>";
let stage = "dev";
let webUrl = (process.env.FOGMODE_WEB_URL ?? "http://localhost:5173").replace(/\/+$/, "");
let outageWindow;
let disableOutage = false;
let dryRun = false;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (!arg) continue;
  if (arg === "--trip-id" && args[i + 1]) {
    tripId = args[++i];
  } else if (arg === "--stage" && args[i + 1]) {
    stage = args[++i];
  } else if (arg === "--web-url" && args[i + 1]) {
    webUrl = String(args[++i]).replace(/\/+$/, "");
  } else if (arg === "--outage" && args[i + 1]) {
    outageWindow = args[++i];
  } else if (arg === "--no-outage") {
    disableOutage = true;
  } else if (arg === "--dry-run") {
    dryRun = true;
  } else if (!arg.startsWith("-")) {
    scenarioName = arg;
  }
}

const scenario = scenarios[scenarioName];
if (!scenario || scenarioName === "_comment") {
  const valid = Object.keys(scenarios).filter((k) => k !== "_comment");
  console.error(`Unknown scenario "${scenarioName}". Available: ${valid.join(", ")}`);
  process.exit(1);
}

const payload = {
  runs: scenario.runs,
  speed: scenario.speed,
  ...(scenario.fault && !disableOutage ? { fault: scenario.fault } : {}),
};

if (outageWindow) {
  const [apiDownFrom, apiDownUntil] = outageWindow.split("/");
  if (!apiDownFrom || !apiDownUntil) {
    console.error("--outage must be <apiDownFrom>/<apiDownUntil> ISO timestamps");
    process.exit(1);
  }
  payload.fault = { apiDownFrom, apiDownUntil };
}

const functionName = `fogmode-${stage}-replayer`;
const tripUrl = `${webUrl}/trips/${encodeURIComponent(tripId)}`;
const payloadJson = JSON.stringify(payload);

console.log(`Scenario: ${scenarioName} (${scenario.description})`);
console.log(`Trip URL: ${tripUrl}`);
console.log(`Lambda:   ${functionName}`);
console.log(`Payload:  ${payloadJson}`);

if (dryRun) {
  console.log(
    `\n[dry-run] Command:\naws lambda invoke --function-name ${functionName} --cli-read-timeout 0 --cli-connect-timeout 10 --cli-binary-format raw-in-base64-out --payload '${payloadJson}' out.json`,
  );
  process.exit(0);
}

const tmpDir = mkdtempSync(path.join(os.tmpdir(), "fogmode-replay-"));
const outFile = path.join(tmpDir, "out.json");

try {
  const result = spawnSync(
    "aws",
    [
      "lambda",
      "invoke",
      "--function-name",
      functionName,
      // A replay can run for minutes. The CLI's default 60 s read timeout would retry the call
      // and start the same replay again.
      "--cli-read-timeout",
      "0",
      "--cli-connect-timeout",
      "10",
      "--cli-binary-format",
      "raw-in-base64-out",
      "--payload",
      payloadJson,
      outFile,
    ],
    { encoding: "utf8" },
  );

  if (result.error) {
    console.error(`Failed to run aws CLI: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(
      result.stderr || result.stdout || `aws lambda invoke exited with ${result.status}`,
    );
    process.exit(result.status ?? 1);
  }

  console.log("\nLambda response:");
  console.log(readFileSync(outFile, "utf8"));
  console.log(`\nOpen verdict page: ${tripUrl}`);
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
