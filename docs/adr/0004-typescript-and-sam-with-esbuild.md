# 0004. TypeScript everywhere; SAM templates; esbuild bundles

Status: Accepted (2026-12-18) The SAM part is superseded by [0005](0005-terraform-and-github-actions.md).

## Context

The team writes TypeScript. The Lambdas, the contracts and the web app should share one
language, one toolchain and one set of types.

## Decision

- One npm workspaces monorepo: `contracts`, `services/ingest`, `services/engine`, `web`.
- Lambdas run on `nodejs22.x` (arm64) with Powertools for AWS Lambda (logger, tracer, metrics,
  parameters) and Middy.
- Infrastructure stays in AWS SAM templates.
- `scripts/bundle-lambdas.mjs` bundles each `src/handlers/<name>.ts` with esbuild into
  `dist/<name>/index.js`, and each function's `CodeUri` points there. Deploy with `sam deploy`;
  don't use `sam build`, whose npm step can't resolve workspace packages such as
  `@fogmode/contracts`.
- The AWS SDK v3 is not bundled: the Node.js runtime provides it.
- Vitest for tests, Biome for lint and format, TypeScript `strict` with `noUncheckedIndexedAccess`.

## Consequences

- One `npm ci` installs everything; one `npm run check` lints, type-checks and tests everything.
- Contract types are generated from the JSON Schemas, so a schema change shows up as type errors
  in both services.
- `sam local invoke` works after `npm run build`, against the bundled files.
