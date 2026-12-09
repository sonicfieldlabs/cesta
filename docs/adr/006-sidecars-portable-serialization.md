# ADR-006: Sidecars are portable canonical serializations

- Status: Accepted
- Date: 2026-08-09

## Context

Operational databases are efficient for editing and search but insufficient as a portable,
human-readable archive.

## Decision

The running database will be transactional source of truth. A versioned Cesta JSON sidecar is
the canonical portable serialization of each logical aggregate. External sidecars enter through
validation and conflict handling, not uncontrolled dual writes.

## Consequences

Milestone 1 includes schema validation and export/import equality tests. Desktop saves will
atomically regenerate sidecars in Milestone 2.
