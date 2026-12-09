# Portable exports and public integration

Milestone 7 separates private archival portability from public distribution. They use related
metadata but are deliberately not interchangeable.

## Project bundle

A `.cesta.zip` Project bundle contains:

```text
cesta-project.json
metadata/project.json
metadata/project-template.json
metadata/activities/*.json
metadata/items/*.cesta.json
data/<item-id>/<asset-id>/<safe-filename>   # complete mode only
exports/items.csv
exports/locations.geojson
manifests/sha256.txt
README.txt
```

`content_mode` is either `complete` or `metadata_only`. Complete mode requires every managed Asset
payload and verifies it against the Asset's declared byte length and SHA-256 before ZIP creation.
Metadata-only mode records every absent managed Asset ID in `omitted_asset_ids`; omission is never
presented as preservation. External references remain references in both modes.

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

## Public dataset

A public dataset contains one reduced Project and its eligible Items. An Item must be published,
public, and affirmatively allowed for publication. The representation includes only:

- bibliographic Project/Item fields;
- public listening records;
- effective publication geometry, never the separate exact assertion;
- ready `web_preview` and `excerpt` Assets;
- a reduced license/public-location rights statement.

The static ZIP includes canonical JSON, CSV, GeoJSON, and `SHA256SUMS`. Verification recalculates
every digest and re-applies public eligibility/role checks after extraction.

The unauthenticated API and the reusable React player/map consume this same projection. Public
responses do not contain original filenames, object keys, raw extraction reports, private notes,
rights-holder notes, or exact-only geometry.
