# ADR-001: One schema, two distributions

- Status: Accepted
- Date: 2026-08-09

## Context

Cesta must serve an account-free local archive and an invite-only multi-user installation
without creating two incompatible products.

## Decision

Cesta Desktop and Cesta Server share the React interface, TypeScript domain package, JSON
Schemas, repository interfaces, export logic, i18n messages, and API contracts. Distribution
adapters may differ, but they cannot redefine the logical Item aggregate.

## Consequences

Every contract change is reviewed across both profiles. Native Rust remains narrow and starts
with file, database, and process capabilities in Milestone 2; React never contains storage SQL.
