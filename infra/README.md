# Infrastructure

Terraform for everything Fog Mode runs on, delivered by GitHub Actions. Owner: Mrinal (the engine
and web modules: Prashant). Setup and operations: [docs/runbook.md](../docs/runbook.md). Why:
[ADR 0005](../docs/adr/0005-terraform-and-github-actions.md).

```text
infra/
├── bootstrap/           Once per AWS account, from a laptop with admin rights
│   ├── state.tf         S3 bucket for every environment's state (versioned, locked, kept)
│   ├── github.tf        GitHub OIDC provider; plan role; one deploy role per environment
│   └── boundary.tf      Permissions boundary every workload role must carry
├── terraform/           One state per environment: fogmode/<env>/terraform.tfstate
│   ├── main.tf          Wires the four modules
│   ├── envs/            dev.tfvars, prod.tfvars
│   └── modules/
│       ├── foundation/  Event bus, Trips and TrainRuns tables, recordings bucket, ops alerts, budget
│       ├── ingest/      Poller, ticker, replayer, trips API; HTTP API; schedules; alarms
│       ├── engine/      Risk engine, Telegram notifier, user alerts topic, DLQ; alarms
│       ├── web/         Site bucket, site-server Lambda and HTTP API (security headers, SPA routes)
│       └── lambda-function/  One Lambda with its role, logs, alarm and async settings
└── .tflint.hcl
```

## Required by the challenge

| Service     | Where                                                                               |
| ----------- | ----------------------------------------------------------------------------------- |
| EventBridge | The `fogmode-<env>` bus and the engine's rule; Scheduler runs the poller and ticker |
| Lambda      | Every piece of logic: poller, ticker, replayer, trips API, risk engine, notifier    |
| DynamoDB    | Trips and TrainRuns tables                                                          |
| SNS         | User alerts (email, and Telegram through the notifier) and the team's ops alerts    |

## Pipeline

| Workflow                  | When                                | Does                                                                       |
| ------------------------- | ----------------------------------- | -------------------------------------------------------------------------- |
| `ci.yml` (→ `checks.yml`) | Pull request                        | Lint, types, tests, build; `terraform fmt`, `validate`, TFLint; actionlint |
| `plan.yml`                | Pull request touching infra or code | `terraform plan` for dev and prod, posted as a PR comment                  |
| `deploy.yml`              | Push to `main`, or by hand          | Checks, one build, dev, then prod after approval                           |
| `destroy.yml`             | By hand only                        | Lifts deletion protection, then `terraform destroy` for one environment    |

Every AWS call uses short-lived OIDC credentials: the plan role (read-only) for plans, and the
environment's deploy role, which only that GitHub environment can assume, for deploys.

## Guard rails

- State: S3 with native locking, versioned, encrypted, TLS only; the bucket can't be destroyed by
  Terraform.
- Every role the pipeline creates must carry `fogmode-<env>-workload-boundary`; the deploy role
  can't create one without it, or touch anything outside `fogmode-<env>-*`.
- Prod: DynamoDB deletion protection and point-in-time recovery; the recordings bucket survives
  a destroy unless the destroy workflow lifts it.
- Secrets go GitHub → SSM in the deploy; Terraform never reads or stores them.

## By hand

```powershell
./scripts/infra.ps1 -Action plan -Environment dev
```

Also `apply`, `destroy` and `output`; `./scripts/infra.sh` on macOS or Linux. They need your own
AWS credentials and build the Lambdas first, because Terraform zips `services/*/dist`.
