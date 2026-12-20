# Runbook

How to set up, deploy, operate and tear down Fog Mode. Region: `ap-south-1` (Mumbai).
Environments: `dev` (deployed on every push to `main`) and `prod` (deployed after approval).

How it fits together: [infra/README.md](../infra/README.md). Why:
[ADR 0005](adr/0005-terraform-and-github-actions.md).

## One-time setup

Done once, in this order. Step 1 needs an AWS administrator; step 2 needs an admin of the GitHub
repository.

### 1. Bootstrap the AWS account

On a laptop with Terraform 1.10 or later, the AWS CLI v2 and Node.js 24, signed in to the team
account as an administrator (`aws sts get-caller-identity` shows the right account):

```powershell
./scripts/infra.ps1 -Action bootstrap
```

On macOS or Linux: `./scripts/infra.sh bootstrap`. Terraform shows its plan and asks before
creating:

- the state bucket `fogmode-tfstate-<account>-ap-south-1` (versioned, encrypted, never deleted
  by Terraform),
- the GitHub OIDC identity provider (set `create_github_oidc_provider = false` in
  `infra/bootstrap/terraform.tfvars` if the account already has one),
- the read-only plan role, one deploy role per environment, and each environment's permissions
  boundary.

If the repository uses GitHub's immutable OIDC subject claims, set `github_subject_prefix` in
`infra/bootstrap/terraform.tfvars` first (this repository does), or every workflow fails with
"Not authorized to perform sts:AssumeRoleWithWebIdentity". Check with
`gh api repos/<owner>/<name>/actions/oidc/customization/sub`: if `use_immutable_subject` is true,
copy its `sub_claim_prefix`.

At the end it prints the values for step 2. Print them again any time with
`terraform -chdir=infra/bootstrap output github_settings`. Run it again after changing
`infra/bootstrap`; it is safe to repeat.

### 2. Configure GitHub

Repository → Settings.

**Environments** → New environment, twice:

| Environment | Protection                                                                     |
| ----------- | ------------------------------------------------------------------------------ |
| `dev`       | Deployment branches: `main` only                                               |
| `prod`      | Deployment branches: `main` only; Required reviewers: at least one team member |

**Secrets and variables → Actions → Variables**, repository variables:

| Variable            | Value                                             |
| ------------------- | ------------------------------------------------- |
| `AWS_REGION`        | `ap-south-1`                                      |
| `TF_STATE_BUCKET`   | `fogmode-tfstate-<account>-ap-south-1`            |
| `AWS_PLAN_ROLE_ARN` | `arn:aws:iam::<account>:role/fogmode-github-plan` |

**Environment variable**, in each environment (Environments → `dev` or `prod`):

| Variable              | Value                                                     |
| --------------------- | --------------------------------------------------------- |
| `AWS_DEPLOY_ROLE_ARN` | `arn:aws:iam::<account>:role/fogmode-github-deploy-<env>` |

**Environment secrets**, in each environment:

| Secret               | Value                                                |
| -------------------- | ---------------------------------------------------- |
| `RAILRADAR_API_KEY`  | RailRadar API key                                    |
| `TELEGRAM_BOT_TOKEN` | Token from @BotFather (leave unset to skip Telegram) |

**Repository secret** (optional): `OPS_ALERT_EMAIL`, the team address for alarms and the budget
alert. AWS emails it a confirmation link after the first deploy.

The prod deploy points the bot at the trips API (`POST /telegram/webhook`), so any message to the
bot gets the sender's chat ID back. Dev never does, so it can share prod's bot token. The trip form
links to the bot by its username, `TELEGRAM_BOT` in `web/src/pages/trip-entry/TripEntryPage.tsx`.

### 3. First deploy

Push to `main`, or Actions → Deploy → Run workflow. The deploy copies the secrets into SSM
Parameter Store (`/fogmode/<env>/railradar-api-key`, `/fogmode/<env>/telegram-bot-token`),
creates a random session-signing key at `/fogmode/<env>/jwt-secret` if there is none, runs
`terraform plan` and `apply`, builds the web app against the new API, uploads it, and smoke-tests
the site and the API. The job summary links both. Approve the prod job when it asks.

### 4. Turn polling on

The poller and ticker schedules start off to save RailRadar quota. Once a trip created on the web
app shows a verdict, set `schedules_enabled = true` in `infra/terraform/envs/<env>.tfvars` and
merge it.

### 5. Turn phone calls on (optional)

Phone-call alerts go out through Twilio and stay off until this is set. In each environment that
should call (Environments → `dev` or `prod`):

| Kind     | Name                    | Value                                                                      |
| -------- | ----------------------- | -------------------------------------------------------------------------- |
| Variable | `VOICE_PROVIDER`        | `twilio`                                                                   |
| Variable | `TWILIO_ACCOUNT_SID`    | The account SID from the Twilio console (`AC…`)                            |
| Variable | `TWILIO_FROM_NUMBER`    | Your Twilio number in E.164 form, such as `+14155550100`                   |
| Variable | `TWILIO_TWIML_URL`      | A TwiML Bin URL that says `{{text}}`; required on a Twilio trial account   |
| Secret   | `TWILIO_AUTH_TOKEN`     | The auth token from the Twilio console                                     |
| Secret   | `VOICE_ALLOWED_NUMBERS` | Numbers that may be called, comma-separated; `*` (prod only) allows anyone |

Then redeploy. The deploy copies the token to `/fogmode/<env>/twilio-auth-token`. A passenger is
called only if they ticked consent and their number is allowed; a Twilio trial account can also
call only the numbers verified in its console. The plan comment on pull requests sees
repository-level values only, so settings made per environment show there as changes.

## Everyday

| To                                | Do                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| Ship a change                     | Pull request (CI and a plan comment for dev and prod), review, merge                  |
| Redeploy one environment          | Actions → Deploy → Run workflow → choose the environment                              |
| See what a change would do        | Actions → Terraform plan → Run workflow, or `./scripts/infra.ps1 -Action plan`        |
| Rotate the RailRadar key          | Update the `RAILRADAR_API_KEY` environment secret, then redeploy that environment     |
| Change limits, retention, budgets | `infra/terraform/envs/<env>.tfvars` or the defaults in `infra/terraform/variables.tf` |

Deploys of one environment never overlap: a second one waits for the first.

## Replay a recorded night

```powershell
npm run replay -- fog-outage --trip-id <tripId> --web-url <web-url>
```

Or invoke the replayer directly:

```powershell
aws lambda invoke --function-name fogmode-dev-replayer --cli-read-timeout 0 --cli-binary-format raw-in-base64-out --payload file://replay.json out.json
```

`replay.json` format: see the header of `services/ingest/src/handlers/replayer.ts`. Add a `fault`
window to show the outage handling in the demo. `--cli-read-timeout 0` matters: without it the
CLI gives up after 60 s and starts the same replay again.

- Create the demo trip first (on the web app, for the recorded date), so the replay has a trip to
  update. Its runs stop being polled once their connection time has passed.
- A replay from the start clears the verdict, state and push count of every trip watching its
  runs, so the night plays out from scratch (and its alerts are sent again). A resume with
  `"from"` keeps them.
- Runs the poller is still polling live are skipped, and listed in `skippedRuns`.
- At `"speed": 120` a 6-hour night takes 3 minutes. If the result says `"finished": false`,
  invoke again with `"from"` set to its `resumeFrom`.

## Watch it

```powershell
aws logs tail /aws/lambda/fogmode-dev-poller --follow
```

Every log group: `./scripts/infra.ps1 -Action output -Environment dev` (`log_groups`).

| Alarm                                    | Meaning                                      | First step                                      |
| ---------------------------------------- | -------------------------------------------- | ----------------------------------------------- |
| `fogmode-<env>-poller-errors`            | The poller itself crashes                    | Poller logs                                     |
| `fogmode-<env>-ticker-errors`            | The ticker crashes                           | Ticker logs                                     |
| `fogmode-<env>-trips-api-errors`         | The trips API crashes                        | Trips API logs                                  |
| `fogmode-<env>-trips-api-5xx`            | Passengers get server errors                 | Trips API logs, then API access logs            |
| `fogmode-<env>-railradar-failures`       | RailRadar calls failing                      | RailRadar status; check the key and quota       |
| `fogmode-<env>-risk-engine-errors`       | The engine crashes                           | Risk engine logs                                |
| `fogmode-<env>-telegram-notifier-errors` | Telegram alerts can't be sent                | Notifier logs; check the bot token              |
| `fogmode-<env>-engine-dlq`               | Events or alerts failed every retry          | Read the messages in the DLQ, fix, then redrive |
| `fogmode-<env>-alert-delivery-failures`  | An alert, its event or a subscription failed | Risk engine and notifier logs                   |
| `fogmode-<env>-web-errors`               | The site server crashes                      | Logs of `/aws/lambda/fogmode-<env>-web`         |
| `fogmode-<env>-web-5xx`                  | Passengers can't open the site               | Site server logs; check the bucket has the app  |

Alarms go to the ops alerts topic, which emails `OPS_ALERT_EMAIL` once it is confirmed.

## Cost

Everything is serverless and pay-per-use; a hackathon's traffic costs a few dollars. Dev sets an
account-wide monthly budget (`monthly_budget_usd`) that emails `OPS_ALERT_EMAIL` at 80% of
actual spend and 100% of forecast.

## Tear down

Actions → Destroy → Run workflow → choose the environment and type its name again. Prod also
needs its reviewers' approval. The workflow lifts prod's deletion protection first, then deletes
everything Terraform made in that environment, data included. Tick "delete secrets" to also
remove its SSM parameters.

From a laptop instead: `./scripts/infra.ps1 -Action destroy -Environment dev` (Terraform asks to
confirm).

The bootstrap stays: it holds the state for every environment. To remove it too, destroy both
environments first, then empty the state bucket, remove `prevent_destroy` from
`infra/bootstrap/state.tf`, and run `terraform destroy` in `infra/bootstrap`.
