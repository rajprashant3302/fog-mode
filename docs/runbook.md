# Runbook

How to deploy, operate and tear down Fog Mode. Region: `ap-south-1` (Mumbai). Stage: `dev`
unless stated.

## Prerequisites

- Node.js 24 (`.nvmrc`) and npm
- AWS CLI v2, signed in to the team account (`aws sts get-caller-identity` works)
- [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html)
- `npm ci` at the repository root

## 1. Store the secrets (once per stage)

Create these in the console (Systems Manager → Parameter Store → Create parameter, type
**SecureString**), so the values never land in your shell history:

| Name                              | Value                                                    |
| --------------------------------- | -------------------------------------------------------- |
| `/fogmode/dev/railradar-api-key`  | RailRadar API key                                        |
| `/fogmode/dev/telegram-bot-token` | Token from @BotFather (only if Telegram alerts are used) |

## 2. Deploy

```powershell
./scripts/deploy.ps1
```

This deploys `infra/shared`, then builds and deploys `services/ingest` and `services/engine`. Each
`sam deploy` shows a change set and asks before applying it. On macOS or Linux use
`./scripts/deploy.sh`.

To deploy one stack: `./scripts/deploy.ps1 -Stack engine`. Never run `sam build`; see
[ADR 0004](adr/0004-typescript-and-sam-with-esbuild.md).

Note the ingest stack's `TripsApiUrl` output: the web app needs it.

## 3. Host the web app on Amplify

1. Amplify console → Create new app → connect the GitHub repository, branch `main`.
2. Tick "My app is a monorepo" and set the root directory to `web`. Amplify reads `amplify.yml`.
3. Environment variables: `AMPLIFY_MONOREPO_APP_ROOT=web`, `VITE_API_BASE_URL=<TripsApiUrl>`.
4. Build settings → build image: choose one with Node.js 24, or add it under live package updates.
5. Rewrites and redirects → add a rewrite so page refreshes on `/trips/...` work:
   source `</^[^.]+$|\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff|woff2|ttf|map|json|webp)$)([^.]+$)/>`,
   target `/index.html`, type `200 (Rewrite)`.
6. Redeploy the ingest stack with `CorsAllowOrigin` set to the Amplify URL for prod.

## 4. Turn polling on

The poller and ticker schedules start disabled to save RailRadar quota. Once the poller works:

```powershell
cd services/ingest
sam deploy --parameter-overrides Stage=dev SchedulesState=ENABLED
```

`--parameter-overrides` replaces the list in `samconfig.toml`, so repeat `Stage` (and, for prod,
every parameter in the prod section).

## Replay a recorded night

```powershell
aws lambda invoke --function-name fogmode-dev-replayer --cli-binary-format raw-in-base64-out --payload file://replay.json out.json
```

`replay.json` format: see the header of `services/ingest/src/handlers/replayer.ts`. Add a `fault`
window to show the outage handling in the demo.

- Create the demo trip first (on the web app, for the recorded date), so the replay has a trip to
  update. Its runs stop being polled once their connection time has passed.
- Runs the poller is still polling live are skipped, and listed in `skippedRuns`.
- At `"speed": 120` a 6-hour night takes 3 minutes. If the result says `"finished": false`,
  invoke again with `"from"` set to its `resumeFrom`.

## Watch it

```powershell
sam logs --stack-name fogmode-dev-ingest --name PollerFunction --tail
```

| Alarm                            | Meaning                   | First step                                      |
| -------------------------------- | ------------------------- | ----------------------------------------------- |
| `fogmode-dev-poller-errors`      | The poller itself crashes | Poller logs                                     |
| `fogmode-dev-railradar-failures` | RailRadar calls failing   | RailRadar status; check the key and quota       |
| `fogmode-dev-risk-engine-errors` | The engine crashes        | Risk engine logs                                |
| `fogmode-dev-risk-engine-dlq`    | Events failed every retry | Read the messages in the DLQ, fix, then redrive |

Alarms go to the ops alerts topic. Subscribe an email by deploying the shared stack with
`OpsAlertEmail=<address>` and confirming the email AWS sends.

## Cost

Everything is serverless and pay-per-use; a hackathon's traffic costs a few dollars at most. Set
an AWS Budget with an email alert anyway.

## Tear down

Empty the recordings bucket first, then delete in reverse order:

```powershell
sam delete --stack-name fogmode-dev-engine
```

```powershell
sam delete --stack-name fogmode-dev-ingest
```

```powershell
sam delete --stack-name fogmode-dev-shared
```

Delete the SecureString parameters by hand if you no longer need them.
