# 0003. Share resource names through SSM, not stack exports

Status: Accepted (2026-12-18) Superseded by [0005](0005-terraform-and-github-actions.md).

## Context

The ingest and engine stacks both need the event bus, the tables and the ops alerts topic.
CloudFormation exports (`Fn::ImportValue`) would lock the shared stack: an exported value can't
change while another stack imports it, which makes redeploying painful during a hackathon.

## Decision

The shared stack writes each name to SSM Parameter Store under `/fogmode/<stage>/`. The service
stacks take them as `AWS::SSM::Parameter::Value<String>` parameters, resolved at deploy time.

## Consequences

- Stacks deploy independently, in the order shared, then ingest and engine in either order.
- Renaming a shared resource needs a redeploy of the stacks that use it.
- Secrets live under the same prefix but are created by hand as SecureStrings, never in a
  template (docs/runbook.md).
