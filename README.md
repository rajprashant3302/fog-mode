# Fog Mode

Know before each junction whether you'll make your next train, and what to take if you won't.

Fog Mode watches a journey of two to four trains through North India's fog season. It estimates the
chance of missing each change of trains from live train status, simulating the trains together
because one foggy night slows them all. When data goes stale or the API fails, it widens
that estimate honestly instead of going quiet. It alerts only when something has really changed,
and it offers the next trains you can still make.

Built for [Winter Hacks](https://www.wemakedevs.org/aws/winter) (WeMakeDevs and AWS Builder Center),
December 17 to 20, 2026.

## Architecture

```text
EventBridge Scheduler ──> ingest: poller ──> RailRadar API
                              │
ingest: replayer ─────────────┤  TrainRunUpdated, TripTick
                              v
                  EventBridge bus (fogmode-<stage>)
                              │
                              v
                  engine: risk engine ──> SNS ──> email, Telegram
                              │
web (HTTP API + Lambda + S3) ──> API Gateway ──> ingest: trips API
                              │
          DynamoDB (Trips, TrainRuns) + S3 (recorded responses)
```

More in [docs/architecture.md](docs/architecture.md). All of it is Terraform, one state per
environment (dev, prod), in [infra/terraform](infra/terraform):

| Module       | Owner    | Creates                                                                      |
| ------------ | -------- | ---------------------------------------------------------------------------- |
| `foundation` | Mrinal   | Event bus, DynamoDB tables, recordings bucket, ops alerts topic, budget      |
| `ingest`     | Mrinal   | Poller, ticker, replayer, trips API, schedules, failure alarms               |
| `engine`     | Prashant | Risk engine, user alerts topic, Telegram notifier, dead-letter queue, alarms |
| `web`        | Prashant | S3 bucket, site-server Lambda and HTTP API for the web app                   |

## Repository layout

TypeScript everywhere, in one npm workspaces monorepo.

```text
.
├── contracts/                @fogmode/contracts: the agreement between the halves
│   ├── events/  data/  api/  JSON Schemas and OpenAPI (the source of truth)
│   ├── examples/             Valid examples, used as test fixtures
│   └── src/                  Generated TypeScript types + test helpers
├── services/
│   ├── ingest/               @fogmode/ingest: data in (Mrinal)
│   │   ├── src/handlers/     One file per Lambda
│   │   ├── src/railradar/    The only RailRadar client
│   │   ├── src/resilience/   Retry and circuit breaker
│   │   ├── src/...           events, location, storage, lib
│   │   └── test/unit/
│   └── engine/               @fogmode/engine: decision out (Prashant)
│       ├── src/handlers/
│       ├── src/model/        A1, D2, T, fog factor, Monte Carlo
│       ├── src/alerts/       States, push policy, messages
│       ├── src/...           alternatives, stations, notify, storage, events, lib
│       └── test/unit/
├── web/                      @fogmode/web: React + Vite + Tailwind, served from S3 by a Lambda
│   └── src/pages/            trip-entry (Mrinal), verdict (Prashant)
├── infra/
│   ├── bootstrap/            Run once per AWS account: state bucket, GitHub OIDC roles
│   └── terraform/            Everything else, per environment (envs/dev.tfvars, prod.tfvars)
├── .github/workflows/        CI, terraform plan, deploy, destroy
├── docs/                     Architecture, decision records, runbook
└── scripts/                  Bundling, Terraform and replay scripts
```

## Getting started

Prerequisites: Node.js 24 (see `.nvmrc`). To deploy by hand: AWS CLI v2, Terraform 1.10 or later, an
AWS account.

```powershell
npm ci
```

```powershell
npm run check
```

| Command                           | What it does                                                 |
| --------------------------------- | ------------------------------------------------------------ |
| `npm run check`                   | Lint, type-check and test every workspace                    |
| `npm test`                        | Vitest in every workspace                                    |
| `npm run typecheck`               | `tsc --noEmit` in every workspace                            |
| `npm run lint` / `npm run format` | Biome check / fix                                            |
| `npm run build`                   | Bundle the Lambdas into `services/*/dist`, build the web app |
| `npm run generate`                | Regenerate contract types after changing a JSON Schema       |
| `npm run dev -w @fogmode/web`     | Web app at http://localhost:5173                             |

## Deploy

GitHub Actions deploys every push to `main`: checks, then dev, then prod once a reviewer approves.
Pull requests get a `terraform plan` for both environments as a comment. `Destroy` (run by hand)
takes an environment down. One-time setup and everything else: [docs/runbook.md](docs/runbook.md)
and [infra/README.md](infra/README.md).

## Run the demo

1. **Put the secrets in GitHub** (environment secrets `RAILRADAR_API_KEY` and, for Telegram, `TELEGRAM_BOT_TOKEN`). Each deploy copies them to SSM Parameter Store.
2. **Deploy:** push to `main`, or run the `Deploy` workflow. The job summary links the web app and the API.
3. **Create the demo trip & confirm email:**
   - Open the web app, enter both train legs, change station, passenger profile, and your email address, then submit.
   - Note the trip ID from the `/trips/<tripId>` URL.
   - Open your inbox and click the **AWS SNS subscription confirmation link** (alerts will not arrive by email until you confirm).
4. **Ensure recorded runs are in S3** (the `recordings_bucket_name` output, `fogmode-<stage>-recordings-<account>-<region>`) and match the `runs` listed in `scripts/replay-scenarios.json`.
5. **Start the replay (with outage window):**

   ```bash
   npm run replay -- fog-outage --trip-id <tripId> --web-url <your-web-url>
   ```

   Or override the outage timestamps directly:

   ```bash
   npm run replay -- fog-clean --trip-id <tripId> --outage 2026-12-18T21:30:00+05:30/2026-12-18T22:00:00+05:30
   ```
6. **Watch the verdict & outage recovery:**
   - Keep the printed `<web-url>/trips/<tripId>` page open as `VerdictPage` refreshes every 15s (or scrub the snapshot timeline slider).
   - During the `fault` window, the source label switches to `Stale`, the arrival window widens, and you can tap **Share phone GPS** to submit a live phone fix.
   - When the risk engine crosses into `AT_RISK` or `LIKELY_MISSED` (or changes `recommendedTrain`), your confirmed email receives the alert with the next scheduled options and `decideBy` time.

## Working agreement

- `infra/` and `services/ingest/` belong to Mrinal. `services/engine/` belongs to Prashant.
  `web/` is split by page.
- A change to `contracts/` needs both owners' approval and must stay backwards compatible.
- Every change goes through a pull request that the other person reviews.

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Data credits

Live train data comes from [RailRadar](https://railradar.in/docs), an independent service that is
not affiliated with Indian Railways, CRIS or IRCTC. Station data comes from
[datameet/railways](https://github.com/datameet/railways) (CC0).

## AI tools used

- Claude Code: initial repository scaffold.
- Add every other AI coding tool you use here. The hackathon rules require the list in the writeup.

## License

[MIT](LICENSE)
