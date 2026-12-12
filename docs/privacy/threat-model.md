# Threat model and privacy checklist

Scope: Milestones 0–9 local and hosted distributions and the data contracts they establish.

## Assets and people to protect

- Original recordings and their checksums.
- Exact capture and listening locations.
- Personal notes, identifiable speech flags, contributor identities, and contact details.
- Rights, consent, withdrawal, and publication decisions.
- Authentication tokens and hosted storage credentials.

## Primary threats

- An exact location leaks through a public export or user interface.
- A private original is exposed through a guessable URL.
- A leaked invitation or bearer token is replayed, logged, or stored in plaintext.
- A route forgets a project filter or selects a private aggregate for a reduced role.
- An upload escapes the object-store root, exhausts storage, or disguises unsupported bytes behind
  an audio filename or declared MIME type.
- A parser or filename reaches a shell unsafely.
- A stale edit silently overwrites another revision.
- A listening account or time annotation becomes attached to the wrong author, Item, or Asset.
- Import replaces an existing aggregate without conflict review.
- A crafted ZIP traverses outside an import target, expands excessively, omits declared data, or
  presents metadata that disagrees with its bytes.
- Machine-produced material is displayed as human-authored or as confirmed fact.
- An external agent receives an Item, original, or exact location without a Project and Item-level
  machine-processing decision.
- An imported research envelope drops unknown provenance or silently upgrades unknown rights.
- A plugin manifest is mistaken for trusted executable code.
- An edit render overwrites an original, uses altered source bytes, or loses its recipe lineage.
- Browser metadata storage is mistaken for durable binary preservation.

## Implemented controls

- Exact and public geometries are distinct schema properties and domain values.
- Exact and public viewport candidates use separate SQLite R-Tree indexes. Hidden locations are
  never inserted into the public index; generalized geometry is indexed only in its public form.
- Visibility, consent, rights, actor kind, provenance, and revision are explicit.
- Listening records retain stable author attribution; annotations retain record and Asset foreign
  keys plus validated non-negative time ranges.
- A sidecar carries private metadata and media references. Preserve the actual files separately. Map GeoJSON export is explicitly
  scope-selectable; its public projection contains only effective public geometry and omits hidden
  locations without serializing the exact geometry.
- Hosted invitation and session tokens are high-entropy opaque values. PostgreSQL stores only their
  SHA-256 hashes; invitations are one-use and expiring, sessions expire and can be revoked, and
  neither secret enters audit events.
- Administrator, coordinator, facilitator, contributor, cataloger, and viewer capabilities are
  checked in the hosted workflow. PostgreSQL repeats membership and sensitive-record checks with
  transaction-local actor context, restricted runtime roles, RLS, and minimal table grants.
- Public/reduced Items are stored separately from full private aggregates. Exact geometry lives in
  `item_location_secrets`; original object keys and raw extractor reports live in `asset_objects`.
  Those secret tables have owner/staff policies and are not queried for viewer/public responses.
- Public projections omit internal user IDs, provenance raw values, private notes, exact-only
  geometry, original filenames, object keys, raw embedded metadata, and original Assets after
  publication.
- Object keys accept only normalized segments under one configured root. User filenames remain
  metadata and never choose a path. Upload parts are streamed, cumulative size-limited, assembled
  in temporary storage, and checked against declared size, SHA-256, and sniffed audio type before
  atomic promotion to a content-addressed immutable key.
- Original streams require a valid session and an owner or staff role. Public URLs never contain an
  object key, and permission failure does not disclose whether a guessed Asset exists.
- PostgreSQL worker claims use `FOR UPDATE SKIP LOCKED`; unsupported derivative jobs remain queued
  rather than being marked successful without an artifact.
- Edit recipes are versioned and attached to one source Asset. Native and hosted renderers verify
  the source checksum before and after FFmpeg, create a new content-addressed derivative, and record
  both source and recipe IDs. Worker updates to technical metadata do not replace original bytes or source hashes.
- Hosted publication is an explicit coordinator/administrator transition from reviewed status and
  is blocked by absent publication permission, unresolved consent, or confidential sensitivity.
- Project Templates separate draft capture from submission/publication readiness. Configured
  bilingual labels, controlled vocabularies, rights-holder rules, and consent decisions are checked
  by shared domain invariants in local and hosted transitions.
- Batch Activity defaults retain inherited provenance, while later per-Item and bulk edits retain
  user provenance instead of silently replacing the source relationship.
- Failed native ingestion jobs retain their bounded request and can be retried without overwriting
  an existing content-addressed original. Hosted retries require a staff role and apply an RLS
  transition from failed to queued.
- Publication, review, upload, Item creation, and invitation decisions produce actor-attributed
  audit events without secrets.
- The system uses no analytics or remote model. The hosted filesystem store and PostgreSQL are
  locally operated dependencies in the single-node profile.
- Research processing is disabled by default. Project policy, Agent enablement, capability and
  runtime allowlists, and Item `machineProcessingAllowed` are independent checks. The default MCP
  host advertises no tools, so adding the endpoint does not activate external access.
- Agent and hybrid Listening Records require execution provenance and retain a distinct actor kind;
  human records remain independent. Agent identity includes its responsible user or Project policy.
- Acousmata import preserves the complete source envelope, promotes only recognized epistemic
  values, and does not infer favorable consent. Location export is omitted unless exact or public
  scope is explicitly selected.
- Plugin registration only validates a manifest, starts disabled, and performs no dynamic loading
  or execution. External manifests must at least declare network access.
- Imports validate schema and domain invariants before repository mutation.
- Project bundle import additionally rejects unsafe or repeated paths, excessive file counts or
  expanded size, unmanifested content, descriptor/file disagreement, relationship errors,
  checksum/size failures, incomplete bundles labeled complete, and all existing stable-ID
  conflicts before its target commit begins.
- Static public exports are constructed only from published/public Items with affirmative
  publication permission. Their Asset role allowlist is exactly `web_preview` and `excerpt`;
  original, preservation, edited, channel-preview and external-reference roles cannot
  enter the public projection. Public Item attachments have a separate access check.
- Non-exact public locations use municipality, administrative area, or a generic label rather than
  retaining a potentially exact free-text location label. Hidden locations produce no geometry.
- Public Project/Item/Asset PostgreSQL policies repeat the published/public and safe-derivative
  constraints. The public Asset route resolves an object only through that constrained query and
  does not accept an object key from the caller.
- Browser audio and attachments use IndexedDB. Clearing the profile can remove them. Shared Pool
  sync transfers selected metadata, excluding audio and attachment bytes. A separate authorized
  API upload or a private export can transfer files. Review older shared Items individually.
- Exact location sharing defaults off. Place searches can send typed text to the displayed service
  on request. Tile fetches can disclose an area. Public geometry may be precise when allowed.
- Hosted public access requires the reviewed Item and template revisions. An explicit withdrawal
  affects subsequent server access and cannot recover prior downloads.
- Tests reject empty non-draft Items, stale revisions, and annotations outside known Asset
  duration; browser, sidecar, and SQLite round trips verify record and time-range attachment.
- Domain, geospatial, repository, UI, and native integration tests verify that public hiding,
  generalization, indexing, querying, and export do not mutate or disclose the exact assertion.
- Native selection uses the Tauri dialog capability; React never receives unrestricted filesystem
  APIs.
- The asset protocol is enabled only for the active Library's `derivatives/` and
  `objects/sha256/` directories (read access for the media the interface shows), not the home
  folder, sidecars, database, staging, or uploads. The webview shows a record's file only when it
  belongs to that record: an object whose digest equals the record's SHA-256, or a derivative inside
  the folder of the record's own Asset (an edit render: its source Asset in the same Item).
- Audio and attachments from the webview reach the Library in 4 MiB chunks written to a private
  staging file and hashed on arrival; an upload past its declared size, or above the limit for its
  purpose (256 MiB for attachments), is aborted and its partial file removed. Bundle objects are
  kept only when their SHA-256 matches the checksum the bundle recorded.
- Source files are opened read-only. Copies are streamed to a job partial, hashed while copying,
  re-hashed at source and destination, moved into a content-addressed path, and made read-only.
- Subprocesses use direct argument arrays without shell interpolation. Import extensions are
  allowlisted and ffprobe must successfully parse the content.
- Sidecars use same-directory atomic rename and `fsync`; SQLite uses foreign keys, WAL, full
  synchronous writes, transactions, and revision checks.
- Raw tool failures and unavailable tools are retained as evidence. They never become neutral or
  fabricated metadata.
- The browser import drawer identifies itself as a design preview and does not claim native work.
- The default contextual base map may request third-party tiles. Geometry remains local, attribution
  is visible, and deployments can provide a blank, local, or self-hosted MapLibre style instead.
- Database and object backups are paired in a named, checksummed bundle. Restore rejects an
  ambiguous database target, checksum mismatch, unsafe archive entries, or non-empty object target.
  A clean PostGIS restore drill verifies migration history, runtime roles, a database probe, and an
  immutable object checksum.

## Remaining hardening before untrusted or confidential archives

- [x] Threat-model native file selection and processing binaries.
- [ ] Add processing timeouts, CPU/memory/disk quotas, and cancellation for hostile media.
- [ ] Add a cross-process library lock and partial-job resumption.
- [x] Test that publication projections omit exact geometry, private originals, and private notes.
- [ ] Add per-project/user storage quotas, upload-rate controls, stale-part cleanup, and reverse
      proxy request-rate limits before exposing self-service uploads to an untrusted population.
- [ ] Add worker CPU/memory/time limits and cancellation around hosted FFmpeg processing. The
      recipe renderer exists, but hostile-media resource controls are not yet complete.
- [x] Complete a development restore drill against a disposable PostGIS database and empty
      object-store directory, with checksummed evidence in the operations runbook.
- [ ] Establish recurring, recorded restore drills for each institution's encrypted off-site
      backups and approve its production recovery authority boundary.
- [ ] Define consent withdrawal and governed purge behavior.
- [ ] Add credential-to-Agent binding, research-call audit events, revocation propagation, secret
      brokering, and resource quotas before enabling a production MCP host.
- [ ] Design a sandboxed plugin runtime before any registered manifest can execute code.
- [ ] Review dependency, font, icon, fixture, FFmpeg, and MediaInfo licenses.
