# Portable exports and public integration

Check the [capability table](capabilities.md) before choosing an export. A private Item
sidecar contains metadata, attribution and references. A browser backup also carries
workstation data and managed files. Public datasets are reduced publications.

## Project bundle

Project titles keep their original script. New Projects use an ID-based slug when a title
has no ASCII letters or digits after normalization or its slug is taken. For an older invalid
slug, the export confirmation shows a replacement used only in the ZIP. The local Project,
its stable ID, revision and links stay unchanged.

A `.cesta.zip` Project bundle contains:

```text
cesta-project.json
metadata/project.json
metadata/project-template.json
metadata/activities/*.json
metadata/items/*.cesta.json
data/…                            # managed audio and Item attachments in complete mode
exports/items.csv
exports/locations.geojson
manifests/sha256.txt
README.txt
```

`content_mode` is either `complete` or `metadata_only`. Complete mode requires every managed Asset
payload and verifies it against the Asset's declared byte length and SHA-256 before ZIP creation.
Metadata-only mode records omitted managed Asset IDs in `omitted_asset_ids` and omitted
attachment IDs in `omitted_attachment_ids`. External references remain references in both modes.

Files are sorted, canonical JSON is used, and ZIP timestamps are fixed for repeatable output. The
manifest records path, digest, size, kind, and Asset/Item identity where applicable. ZIP packaging
uses fflate's asynchronous APIs; SHA-256 comes from Web Crypto.

## Import order

Import performs a complete preflight before calling the target's single commit boundary:

1. enforce safe relative paths plus expanded-size and file-count limits;
2. validate the descriptor against JSON Schema;
3. compare the text and structured manifests;
4. verify every declared file size and SHA-256 and reject undeclared files;
5. deserialize and validate Project, Template, Activities, and Item sidecars;
6. compare canonical metadata files with the descriptor;
7. validate Project/Activity/Item and Asset relationships;
8. verify included and explicitly omitted Asset sets;
9. collect all stable IDs and reject conflicts reported by the destination;
10. commit once.

The Projects screen exports a metadata-only bundle everywhere. In the browser profile it also
exports a complete bundle: audio Assets and attachments stored in IndexedDB are read back, checked
against their recorded size and SHA-256, and written under `data/`; a bundle is never labelled
complete when a file is missing. Importing a complete bundle in the browser stores every verified
payload before the records are committed and points the imported records at the stored copies; a
failed commit releases them again. Attachments travel under manifest kind `attachment` with an
`omitted_attachment_ids` list; bundles written before that list existed import their attachment
records as references. The desktop Library imports complete bundles too: each verified payload is
sent to the Library in chunks, checked again there against the SHA-256 its record declares, and
kept in `objects/sha256/`; the imported records point at those objects. Objects are
content-addressed, so a payload stored before a failed commit is an unreferenced, unchanged file,
never a partial one. The desktop exports complete bundles as well, reading each file from the Library
through the same per-record identity check as playback (its own object or its own Asset's
derivatives); a missing file stops the export.

Project imports use **Projects → Import bundle**. Project ZIPs exclude workstation Notes,
scores, exercises and preferences. The [browser recovery control](local-backup-restore.md#browser)
accepts a verified browser backup or private score ZIP. The latter includes the referenced Items
and their history, the score, Notes, media, attribution and related Project context. A score
JSON alone cannot restore those files. Keep all these private exports under access controls.

## Public dataset

A public dataset contains one reduced Project and its eligible Items. An Item must be published,
public, and affirmatively allowed for publication. Hosted reads additionally require current
review and publication eligibility under the active template. Local public GeoJSON applies
local eligibility and cannot confirm the server's current review. The dataset includes

- bibliographic Project/Item fields,
- current public listening accounts and eligible public attachment metadata,
- effective publication geometry, which may be precise when explicitly public,
- references to ready `web_preview` and `excerpt` Assets,
- a reduced license/public-location rights statement.

The static ZIP includes canonical JSON, CSV, GeoJSON and `SHA256SUMS`. Media bytes require
separate authorized requests to the public content routes. Verification recalculates
every digest and re-applies public eligibility/role checks after extraction.

The unauthenticated API and the reusable React player/map consume this same projection. Public
responses do not contain original filenames, object keys, raw extraction reports, private notes,
rights-holder notes, or exact-only geometry.

## Auditum Record (`org.sonicfieldlabs.cesta/1`)

`@cesta/auditum` (wired into and re-exported from `@cesta/export`) provides a zero-dependency,
`@auditum/core`-compatible adapter for cross-tool exchange under the `org.sonicfieldlabs.cesta/1`
profile:

- **Item bundles (`cestaItemToAuditumBundleInput` / `auditumToCestaItem`):** export an Item as a
  lightweight `'thin'` sidecar referencing audio by `cas:sha256:` digest, a `'full'` embedded
  bundle with verified audio bytes under `media/sha256/<hex>.<ext>`, or an `'absent'` listening-only
  record. Exact/blurred/hidden GPS geometry, private/restricted listening accounts, and
  non-allowlisted local equipment or agent metadata are isolated in `disclosures/`
  (`private_place`, `private_listening`, `owner_local`) rather than written into public layers.
  Redacted exports must be derived through `@auditum/core`'s `projectAuditum()` so a verifiable
  `governance/projection_receipt` layer is recorded.
- **Listening Scores (`cestaScoreToAuditumCollection` / `auditumCollectionToCestaScore`):**
  export and re-import Scores as Tier 2 `auditum.collection/1` (`listening_score`) documents
  carrying sound, listening, text, and `coded_silence` tracks, mixer/automation lanes, and honest
  absent-member records under `missing_member_policy: 'surface_absence'`. `@cesta/export` also
  exposes `stringifyAuditumCollection()` and `parseAuditumCollection()` for deterministic JSON and
  RFC 8785 JCS serialization.

Workstation UI controls for `.auditum` archive export and import are not wired yet; ZIP packing
and cryptographic signature verification use `@auditum/core` directly. See
[`packages/auditum/README.md`](../../packages/auditum/README.md) for package-level details.
