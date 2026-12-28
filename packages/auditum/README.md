# `@cesta/auditum`

Bidirectional adapter between Cesta domain records (`Item`, `ListeningRecord`, `EditRecipe`,
`Location`, `WorkstationNote`, `ListeningScore`) and Auditum Record (`auditum/1`,
`1.0.0-draft.2`) plus Tier 2 collections (`auditum.collection/1`) under the
`org.sonicfieldlabs.cesta/1` profile.

`@cesta/auditum` defines structural types compatible with `@auditum/core` v0.2.0 and has zero
external npm runtime dependencies, keeping it offline-safe and browser-safe. Its public API is
also wired into and re-exported by `@cesta/export`.

## Profile and schemas

- Profile ID: `org.sonicfieldlabs.cesta/1` (`CESTA_AUDITUM_PROFILE`)
- Encounter and layer schema: `auditum.layer/1` (`encounter`, `observation`, `annotation`,
  `derivation`, `governance`)
- Disclosure schema: `auditum.disclosure/1`
- Tier 2 Listening Score collection schema: `auditum.collection/1`
  (`collection_kind: 'listening_score'` or `'constellation'`)

## Item export and import (sidecar and embedded)

`cestaItemToAuditumBundleInput(item, audioBytes?, options?)` builds a deterministic
`AuditumBundleInput` ready to pack with `@auditum/core`'s `packAuditum()`:

- **Sidecar mode (`mode: 'sidecar'` or `'external'`, default when `audioBytes` is omitted):**
  emits lightweight external media descriptors with `cas:sha256:<hex>` resolvers (plus optional
  verified `https://` resolvers) and `projection: 'thin'` without duplicating audio bytes.
- **Embedded mode (`mode: 'embedded'`, default when `audioBytes` is provided):** embeds verified
  audio bytes under `media/sha256/<hex>.<ext>` with `media_bindings` and `projection: 'full'`.
- **Listening-only / audio-absent Items (`projection: 'absent'`):** records explicit
  `media_absence` provenance without fabricating placeholder audio.
- **Redacted exports:** direct authoring of `projection: 'redacted'` is rejected fail-closed;
  build `'full'` or `'thin'` and project through `@auditum/core`'s `projectAuditum()` so a valid
  `governance/projection_receipt` layer is recorded.

`auditumToCestaItem(unpacked, options?)` reconstructs a validated Cesta `Item` (plus optional
`WorkstationNote[]`, preserved foreign profiles, and verified embedded `mediaBytesByAssetId`) from
either Cesta-origin or third-party `.auditum` records. Machine observations remain immutable and
keep `heard_allowed: false` rather than being misclassified as embodied human `heard` accounts.

## Listening Score export and import (`auditum.collection/1`)

- `cestaScoreToAuditumCollection(score, memberMap, options?)` maps Cesta Listening Scores into a
  validated Tier 2 `auditum.collection/1` document (`collection_kind: 'listening_score'`),
  preserving Sound tracks (with `gain_db`/`pan` mixer state and automation lanes), Listening
  tracks, Text tracks, and explicit `coded_silence` intervals (`overrides_sound: true`).
- `auditumCollectionToCestaScore(collection, options?)` re-imports a validated
  `auditum.collection/1` score or constellation into a Cesta `ListeningScore`, surfacing honest
  `absentMembers` (`forgotten`, `withheld`, `unavailable`) under
  `missing_member_policy: 'surface_absence'` and preserving muted or non-overriding
  `inactiveCodedSilences`.
- `validateAuditumCollection(collection)` enforces structural and portable-safety checks
  fail-closed. `@cesta/export` also provides `stringifyAuditumCollection()` and
  `parseAuditumCollection()`.

## Disclosure isolation and safety

Portable public layers never carry exact GPS coordinates, hidden place names, private/restricted
listening prose, credentials, or local filesystem paths:

- **`private_place` (`AUDITUM_PRIVATE_PLACE_AUDIENCE`):** isolates exact/blurred/hidden location
  geometry, altitude, accuracy, and private place details in `disclosures/`; public layers keep
  only permitted generalized or coarse place metadata.
- **`private_listening` (`AUDITUM_PRIVATE_LISTENING_AUDIENCE`):** isolates `'private'` and
  `'restricted'` listening accounts (and any non-public listening visibility not explicitly
  approved via `approvedPublicListeningVisibilities`) in `disclosures/`.
- **`owner_local` (`AUDITUM_OWNER_LOCAL_AUDIENCE`):** isolates non-allowlisted capture equipment
  and agent parameters in `disclosures/`.

Deterministic layer and disclosure IDs are computed with RFC 8785 JCS (`canonicalizeJcs`,
`computeAuditumLayerId`, `computeAuditumDisclosureId`).

## Current boundaries

- `@cesta/auditum` constructs and parses `@auditum/core`-compatible bundle inputs and Tier 2
  collections; ZIP packing, unpacking, signature verification, and `projectAuditum()` projection
  are provided by `@auditum/core` (exercised in `test/auditum-core-interop.test.ts` when
  `@auditum/core` is available locally).
- Workstation web/desktop UI buttons for directly exporting and importing `.auditum` archives are
  not wired yet; use `@cesta/auditum` or `@cesta/export` programmatically.
