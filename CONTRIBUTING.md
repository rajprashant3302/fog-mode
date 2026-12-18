# Contributing

Two people, four days, one `main` branch that always works.

## Ownership

| Path                                                    | Owner    | Reviewer |
| ------------------------------------------------------- | -------- | -------- |
| `infra/`                                                | Mrinal   | Prashant |
| `services/ingest/`                                      | Mrinal   | Prashant |
| `web/src/pages/trip-entry/`                             | Mrinal   | Prashant |
| `services/engine/`                                      | Prashant | Mrinal   |
| `web/` (shell, `pages/verdict/`, styles), `amplify.yml` | Prashant | Mrinal   |
| `contracts/`                                            | Both     | Both     |

## Branches and commits

- Branch from `main`: `mrinal/<short-topic>` or `prashant/<short-topic>`.
- Commit under your own name, in small commits. The history shows who built what.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/):
  `feat(engine): sample the change time`, `fix(ingest): retry 503 with backoff`,
  `test(contracts): add api-down example`.
- Merge to `main` at least twice a day. Small pull requests get reviewed faster.

## Pull requests

- The other person reviews within an hour. Review to understand, not just to approve: both of
  you should be able to explain the whole system.
- Before asking for review, `npm run check` and `npm run build` pass. CI runs the same.

## Code

- TypeScript `strict`. No `any`; use `unknown` and narrow it.
- Lambda handlers stay thin: parse the input, call modules, report. Logic lives in modules with
  unit tests.
- Inject AWS clients through constructors, so tests can use `aws-sdk-client-mock`.
- Use the event's `now`, never `new Date()`, in anything the engine decides. Replays depend on it.
- Write work still to do as `it.fails(...)` spec tests, and `TODO(name)` comments naming the owner.

## Changing a contract

The files in `contracts/` are the agreement between ingest and engine.

1. Only additive changes: new optional fields, or new enum values the other side can ignore.
   Never rename or remove a field during the hackathon.
2. Update the schema and the examples, run `npm run generate`, and fix both services in the same
   pull request.
3. Both owners approve.

## Secrets

Never commit keys or tokens. The RailRadar key and the Telegram bot token live in SSM Parameter
Store as SecureStrings ([docs/runbook.md](docs/runbook.md)). `.env` files are git-ignored; only
`.env.example` files are committed.
