# ADR-007: Machine listening is optional

- Status: Accepted
- Date: 2026-08-09

## Context

Cesta may later exchange listening records with agentic systems, but its archive and field
workflows must remain complete without them.

## Decision

No core screen or invariant depends on AI or an external service. Machine and hybrid Listening
Records use the same envelope but require model, tool, execution, and responsible-policy
provenance. They never overwrite human records.

## Consequences

Milestones 0–1 contain no model dependency, API key, fabricated machine output, or hidden call.
Future integrations are permissioned adapters.
