# ADR-013: Sidecars preserve unknown fields instead of rejecting them

## Status

Proposed. Requires maintainer acceptance before the schema and importer change ships.

## Context

The canonical Item sidecar is validated with `additionalProperties: false` and a pinned
`schema_version` constant, and `deserializeItemSidecar` maps only fields it already knows. Any
sidecar written by a future Cesta version — or carrying a third-party extension field — is
rejected outright, and a re-import through an older installation would drop anything it did not
recognize. For a local-first archive whose exports are the preservation format, this means the
archive cannot read its own future, which contradicts the portability goal in ADR-006 and the
posture already adopted for Listening Record exchange, where the akousma envelope preserves
unknown source fields verbatim rather than rejecting them.

The alternative of pinning versions and adding a migration hook per release was considered. It
keeps validation strict but makes every installation that skips a release unable to read newer
sidecars until it is upgraded, and it cannot represent third-party extensions at all.

## Decision

Sidecar validation distinguishes structural correctness from vocabulary completeness:

- Known fields keep their current strict validation. Nothing about existing shapes loosens.
- Unknown top-level fields and unknown fields inside extensible blocks are preserved: import
  carries them through untouched, and a subsequent export writes them back byte-equivalent under
  canonical key ordering. `custom_fields` remains the designated place for user data; unknown
  fields are for forward and third-party compatibility, not user entry.
- `schema_version` becomes a compatibility floor rather than an equality pin: an importer accepts
  any sidecar whose major version it understands, preserves what it does not recognize, and
  reports — honestly, in the import summary — which fields were carried without interpretation.
- A sidecar is still rejected when a known field is malformed, when identifiers conflict with an
  existing record, or when preserved-original checksums do not verify. Preservation never
  overrides validation of what is understood.

## Consequences

- An archive can round-trip sidecars written by newer Cesta versions without destroying data it
  does not yet understand, matching the akousma-style posture already used for listening exchange.
- Deterministic export ordering must include preserved unknown keys, so canonical serialization
  sorts them with the same rules as known keys.
- The JSON Schemas drop `additionalProperties: false` at preservation boundaries in favor of
  explicit per-field validation, and gain tests asserting unknown-field round-trip stability.
- Import reporting gains a "carried unrecognized fields" notice so preservation stays visible
  rather than silent.
- Until this ADR is accepted and implemented, the current strict behavior stands; nothing in the
  0.1 exports changes retroactively.
