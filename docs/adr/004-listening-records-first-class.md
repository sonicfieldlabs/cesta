# ADR-004: Listening Records are first-class entities

- Status: Accepted
- Date: 2026-08-09

## Context

A sound may receive several non-equivalent listenings, while a listening event may have no
recording.

## Decision

Listening text, author or Actor, time, place, method, visibility, provenance, statements, and
annotations belong to a Listening Record. An Item contains zero or more Audio Assets and zero or
more Listening Records. A non-draft Item needs at least one of either.

## Consequences

The interface offers listening-only creation and preserves separate records. No `notes` column
on Item substitutes for the entity.
