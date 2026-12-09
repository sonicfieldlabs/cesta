# ADR-003: Originals are immutable

- Status: Accepted
- Date: 2026-08-09

## Context

Field recordings and their embedded metadata are preservation sources. A metadata or audio edit
must not alter that evidence.

## Decision

An original Asset is content-addressed, checksummed, and never overwritten. Descriptive edits
change the database and sidecar. Audio edits create a Processing Recipe and a derivative with a
source relation. Raw extraction output remains available beside normalized values.

## Consequences

Repositories expose attach and derive operations rather than writable paths. Tests assert that
original hashes survive aggregate edits and round trips.
