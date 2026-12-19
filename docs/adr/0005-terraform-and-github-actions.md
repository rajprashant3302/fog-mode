# 0005. Terraform and GitHub Actions for infrastructure and delivery

Status: Accepted (2026-12-19). Supersedes [0003](0003-ssm-for-cross-stack-names.md) and the SAM
part of [0004](0004-typescript-and-sam-with-esbuild.md).

## Context

Three SAM stacks deployed from a laptop worked for one person, but not for a team shipping to two
environments: nobody could see a change before it landed, the web app on Amplify needed the API
URL copied over by hand, and the stacks shared names through SSM parameters only because
CloudFormation exports lock the stack that exports them.

## Decision

- **Terraform** describes everything: `infra/bootstrap` once per account (state bucket, GitHub
  OIDC provider and roles), and `infra/terraform` once per environment, from four modules
  (`foundation`, `ingest`, `engine`, `web`). State is in S3 with native locking, one key per
  environment. Modules pass names and ARNs to each other directly; no SSM name parameters.
- **GitHub Actions** delivers it: checks on every pull request, a `terraform plan` for dev and
  prod posted on the pull request, and on every push to `main` one build of the Lambda bundles
  deployed to dev, then, after a reviewer approves, the same bundles to prod. Destroy is a manual
  workflow that needs the environment's name typed again.
- **No AWS keys in GitHub.** Workflows assume roles through OIDC. The plan role is read-only. A
  deploy role trusts only its GitHub environment and can only create roles that carry that
  environment's permissions boundary.
- **Secrets** stay in GitHub environment secrets and are written to SSM by the deploy, never to
  Terraform state.
- **The web app** moves from Amplify into the same Terraform, so the deploy wires the API URL and
  CORS origin itself. It runs without a CDN: a private S3 bucket read by a small Lambda behind its
  own HTTP API, which adds the security headers and serves client-side routes. New AWS accounts
  cannot create CloudFront distributions until AWS Support verifies them, and a passenger site with
  hackathon-scale traffic gains little from edge caching. CloudFront can go in front later with no
  change to the app.

## Consequences

- One pipeline, one source of truth, a reviewed plan before every change, and the same artifact
  in dev and prod.
- Someone with admin rights runs the bootstrap once, and the repository owner sets up the GitHub
  environments, variables and secrets (docs/runbook.md).
- `sam local` is gone; the handlers are tested with Vitest and the deployed dev environment.
