# ADR-009: Hosted authorization and sensitive-value separation

- Status: Accepted
- Date: 2026-08-10

## Context

The hosted profile must let project members collaborate without making original recordings or
exact locations readable through an omitted route filter, a guessed object path, or a public
projection. The same logical Item still needs to export as the canonical desktop sidecar.

## Decision

Invite-only authentication uses expiring, one-use invitation tokens and expiring bearer sessions.
Only SHA-256 hashes of these high-entropy opaque values are persisted. Project roles are checked in
the hosted workflow and repeated in PostgreSQL with a transaction-local actor, restricted runtime
roles, minimal grants, and RLS.

Public/reduced Item JSON is stored separately from the complete private aggregate. Public geometry
is stored and indexed separately from exact geometry; original object keys and raw extraction data
are stored separately from generally readable Asset metadata. Private sidecar export and original
streaming require owner or staff access.

## Consequences

Route handlers cannot safely bypass the hosted workflow by selecting an aggregate directly, and a
missing public-field omission does not reveal columns that are absent from the public row. Writes
must keep normalized filters, the reduced projection, and the canonical private aggregate in one
transaction. The database login must be able to `SET ROLE` to the migration-created runtime roles,
and migration/restore procedures require privileged operational credentials that are never used as
an unswitched application role.
