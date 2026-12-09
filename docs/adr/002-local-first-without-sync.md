# ADR-002: Local-first does not initially mean synchronized

- Status: Accepted
- Date: 2026-08-09

## Context

Automatic synchronization of large media, rights changes, conflicts, and deletions is a
separate product problem.

## Decision

Version 1 uses globally unique IDs, explicit revisions, versioned sidecars, tombstone-ready
records, and portable bundles. Desktop/server exchange is explicit import and export. Automatic
bidirectional synchronization is out of scope.

## Consequences

Round-trip behavior is tested before persistence work. The UI does not promise cloud state or
background sync, and conflicts are surfaced instead of silently merged.
