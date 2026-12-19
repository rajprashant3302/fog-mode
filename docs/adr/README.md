# Architecture decision records

Short notes on decisions that would be expensive to reverse, so nobody has to guess why later.

| ADR                                             | Decision                                              |
| ----------------------------------------------- | ----------------------------------------------------- |
| [0001](0001-split-by-event-bus.md)              | Split the system, and the team, at the event bus      |
| [0002](0002-railradar-through-one-adapter.md)   | Every RailRadar call goes through ingest's adapter    |
| [0003](0003-ssm-for-cross-stack-names.md)       | Share resource names through SSM (superseded by 0005) |
| [0004](0004-typescript-and-sam-with-esbuild.md) | TypeScript everywhere; esbuild bundles (SAM: 0005)    |
| [0005](0005-terraform-and-github-actions.md)    | Terraform and GitHub Actions; OIDC; dev then prod     |

## Adding one

Copy this template to `NNNN-short-title.md` and add it to the table.

```markdown
# NNNN. Title

Status: Accepted (YYYY-MM-DD)

## Context

What forces us to decide.

## Decision

What we chose.

## Consequences

What gets easier, what gets harder.
```
