# ADR-005: Location and time carry semantic roles

- Status: Accepted
- Date: 2026-08-09

## Context

Capture, listening, upload, and publication happen at different places and times. Collapsing
them creates false provenance and can disclose sensitive coordinates.

## Decision

Each spatial or temporal assertion records its role, source, and confidence or confirmation.
Exact and public geometry are independent values. User-confirmed time does not erase raw or
detected source values.

## Consequences

Filters name the date and person role they apply to. Public export requires an explicit
projection and cannot mutate restricted geometry.
