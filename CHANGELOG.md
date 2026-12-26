# Changelog

## Unreleased

- Validate workspace, Project, Activity, media and record references before importing a
  sidecar. Review conflicting records without changing them. Recover unreadable Study
  entries separately and undo quarantine if the readable list has not changed.
- Protect saves and deletions against concurrent edits and linked score sources. Download
  a private Item draft after a conflict and recover unsaved Notes across navigation.
- Review inherited rights and audience choices. Recorder and Study default to Private.
  Copy credit and the public map preview use the permitted place projection.
- Preview outgoing Pool requests, preserve private place notes, keep viewer sessions
  read-only, resolve conflicts and retain local withdrawal receipts.
- Keep every sample inside coded silence quiet. Check microphone input and reference levels
  during calibration. Review GPS age and accuracy or save a take without a location.
- Keep list filters on return, normalize saved fields, support multilingual Project exports
  and show each Timeline event’s own place when available.
- Keep the public player and list in sync. Improve bilingual status messages, contrast,
  keyboard navigation, compact exports and phone layouts.
- Reduce duplicate in-memory copies of large archives. Align the desktop JavaScript and Rust
  dependencies and update affected lockfile entries.

## 0.2.0

### Before updating

- Keep a verified browser backup or a complete copy of your closed desktop Library.
  Save open takes first and keep external media separately. A complete Project ZIP
  covers one Project and excludes workstation Notes and scores.
- Update every Shared Pool client before reconnecting. Use the matching hosted services
  and migrations through 0014. Review existing publications individually before restoring
  public access. Changing a local Item to Private leaves an earlier server copy in place.
  Use **Withdraw Pool copy** to remove it from the Pool. Earlier downloads may remain.
- The desktop build targets Apple silicon. Keep the previous compatible application and
  its pre-upgrade backup until you verify the new copy. Field hardware, signed updates
  and production workshops still require qualification. BirdNET analysis remains disabled.

### What changed

- Private creation choices persist across Activity changes. Listening text stays separate
  from Item summaries. Review outgoing fields and exact-location sharing before syncing.
- Verify managed files in Settings and restore browser backups offline. Desktop Note files
  travel with the Library. Interrupted saves and resets now offer recovery actions.
- Preserve attribution, listening revisions and place details while editing. Use filters,
  map actions and Composer controls on smaller screens. English and Spanish help explains
  where work is stored and which files a backup includes.
- Recover interrupted recordings, prevent competing writers and coordinate playback.
  Browser edits render WAV. Composer schedules cues on a shared audio clock.
- Restore hosted metadata and media together. Publication checks now apply to public pages,
  files and dataset downloads, including after withdrawal.

## Development history before 0.2.0

- Add a [guide to storage, sharing and recovery](docs/architecture/capabilities.md) and
  English and Spanish backup steps. Distinguish real browser WAV rendering from simulated
  native work in the desktop design preview. Cover ZIP contents and offline restore in both
  languages.
- Use one PostgreSQL snapshot for the backup and media inventory. Verify restored files before
  switching database and object storage together. Preserve the previous pair for rollback.
- Add readiness checks and operational metrics. Fix worker metadata updates, render replay
  and lease recovery. Apply hosted migrations through 0014 with the matching services.
- Add Pool destination checks, cancellation, deadlines, per-Item receipts and device cleanup.
  Report blocked private destinations without extending public embed permissions.
- Reconcile delayed desktop update checks with manual operations. Require explicit installation
  and restart. Keep normal BirdNET analysis disabled. Verify cached model files and restrict
  research adapters to declared versions and permissions.

- Keep filters accessible across screen sizes, separate Item actions and provide
  compact map results and keyboard controls for timing and moving Composer cues.
- Preserve bilingual exercise rows, offer a recovery export after failed saves,
  and distinguish Item dates from individual captures and current listenings.
- Improve public link, citation and media recovery, including offline restarts.
  Identify browser and native storage capabilities and playable preview media.
- Reuse media hydration and Library search data. Apply committed Item changes
  without loading the whole archive and add a repeatable browser benchmark.

- Reserve live recorder takes across tabs, save review edits with the local recovery
  copy and stop at a bounded take length. Show microphone and capacity guidance.
- Coordinate playback across the workstation and load queue sources on demand.
  Schedule Composer audio against one sample clock, check cue references and
  export a private, restorable score package with verified media.
- Preserve stored fade shapes and identify browser WAV output and sample peaks.

- Protect unsaved drafts during navigation, keep map geometry and separate capture
  and listening places. Preserve attribution and time zones when editing records.
- Align current and historical Listening views, focus the selected Item on the map
  and add batch previews, per-Item receipts and revision-aware retries in Inbox.

- Save new recordings and attachments with their target Item. Desktop Note attachments
  travel with the Library. Settings can check stored files and copy older Note files.
- Protect concurrent Project imports and queue browser Note file cleanup after save.
  Show pending revisions, download recovery copies and resume interrupted resets.
- Add a verified private browser backup and restore to a fresh profile. Distinguish
  Project ZIP contents from workstation backups and offer a file checklist.

- Preserve private capture choices and keep listening prose separate from summaries.
  Preview Pool fields, scope sync state to the Library and participant, and support explicit
  withdrawal. Restrict map exports and public records to eligible content.
- Bind publication to a reviewed template and Item revision in PostgreSQL. Existing
  publications need individual review after migration. Previously downloaded copies remain.
- Add browser, sharing and SQLite release checks for privacy, persistence, recording, navigation
  and mobile controls. Run them on each candidate before distribution.

### Earlier changes merged on 5–7 December 2026

The following entries describe work at merge time. Check the [current profile limits](docs/architecture/capabilities.md)
before relying on a particular device or deployment.

- Fix geospatial privacy, desktop IPC and ingest, browser blob persistence, worker previews, and
  several interface bugs; split the stylesheet into modules.
- Add an attachments gallery, richer metadata and rights fields, a parametric EQ in edit recipes
  (high-pass, three peaking bands, low-pass; recipes may carry up to six bands), rendering in the browser, and a global mini player.
- Add an AudioWorklet field recorder for lossless PCM WAV with an A-weighted level (IEC 61672 curve,
  approximate; not a calibrated sound level meter), `Leq`/`Lmax`/`L90` statistics, per-microphone
  SPL calibration offsets, and field markers. When the AudioWorklet path is unavailable the
  fallback meter shows unweighted RMS and labels it as such.
- Add a BirdNET 2.4 weights manager: on-demand download or local-folder import with SHA-256
  verification. Analysis is not yet available, and no Analyze action is shown.
- Add canonical listening exercises, a study lexicon, and a guided exercise runner.
- Add a privacy-aware map picker, place search, and polish for the public pages.
- Add a LAN/self-hosted Shared Pool transport, workshop join codes with QR, and a local HTTPS
  stack.
- Add the Tauri 2 updater plugin (signed update artifacts and a `latest.json` endpoint) and a
  macOS release workflow.
- Store preset licences as identifiers (`all-rights-reserved`, `CC-BY-4.0`, `CC-BY-NC-4.0`,
  `CC-BY-SA-4.0`, `CC0-1.0`) and show localized labels. Records saved with a display spelling such
  as `All rights reserved` are read as the identifier and normalized on their next save.
- Drop the milestone label from the API root response.
- Browser archive durability: audio and attachments chosen in the browser are stored in the
  profile's IndexedDB under `browser-idb://` (records written as `browser-session://` are still
  read). Cesta asks for persistent storage on the first durable write; quota and blocked-storage
  failures are reported instead of swallowed; playback URLs are created on demand. Settings shows
  the persistence state, usage and quota, with a button to request persistence.
- Field recorder: takes are written to IndexedDB chunk by chunk while recording, so a crash or a
  closed tab leaves a recoverable take that the recorder offers on its next open. Stop waits at
  most five seconds for the worklet and otherwise finalizes from the stored chunks, marking the
  take as possibly truncated. The WAV is built from one copy of the samples, review offers a
  download, and saving a take is one repository write that releases the stored audio if it fails.
  Leaving the recorder or an editor with unsaved work asks first (navigation, back, reload).
- Stored records that fail validation are set aside instead of failing the whole archive; Settings
  lists them with a JSON download.
- Project bundles: the browser exports a complete bundle (audio, derivatives, attachments) next
  to the metadata-only one, and imports store every verified payload in the browser before the
  records are committed. The bundle schema gains manifest kind `attachment` and an
  `omitted_attachment_ids` list; browser limits are 512 MiB compressed and 1 GiB uncompressed.
- Local archive autosave coalesces a burst of edits into one durable write and prunes recovery
  entries that other tabs left at older revisions.
- Local times (recorder capture time, exercise listenings, editor date fields) are formatted in
  the user's time zone; the UTC clock was previously written as local time. Records already saved
  are left as they are.
- Each view runs inside an error boundary with a "copy diagnostics" action.
- Map: locations whose stored geometry is a line or polygon, or that carry public geometry only,
  open read-only in the Item editor until an editor for them exists; the picker never seeds an
  exact point from public geometry.
- Audio rendering: loudness-normalised derivatives keep the source sample rate on the desktop and
  hosted renderers (FFmpeg's `loudnorm` had left them at 192 kHz), and a mono or stereo output is
  normalised after the downmix rather than before it. Browser renders apply the recipe in order
  (fades relative to the trimmed audio, EQ at its place in the chain), decode at the source sample
  rate, measure loudness per ITU-R BS.1770-4 with gating (it was plain RMS), and say that they
  always write WAV and use a sample-peak ceiling. Peak normalisation is labelled sample peak.
  A `right` downmix of one-channel audio is refused instead of averaged.
- Hosted worker: each source is downloaded and hashed once per job; working files go to a
  disk-backed volume (`TMPDIR`) instead of a 2 GB tmpfs, and stale job directories are swept at
  start; tool versions are read once; a save that loses a revision race is applied again to the
  newer Item (up to three times); waveform peaks cover the whole file in bounded memory; on SIGTERM
  a running job goes back to the queue instead of failing.
- Recipe editor: a slider drag is one undo step; the audition playhead and clock move every
  animation frame without re-rendering the editor; a browser render that cannot be saved releases
  its stored audio; EQ frequency sliders are logarithmic, the response canvas is sharp on
  high-density screens, and the curve is computed only when the EQ changes.
- Field recorder: a mono microphone records mono (it was up-mixed to two identical channels), and
  mono from a stereo input is an explicit mix; changing the microphone, channels or raw-signal
  setting while monitoring reopens the input; a WAV request that the browser cannot honour is
  refused instead of silently recording WebM; the screen wake lock is taken again when the page
  returns to view; level labels name the 33 ms block and the absence of time weighting;
  calibration averages three seconds of A-weighted readings and refuses unweighted or unsteady
  ones; an A-weighted calibration is no longer applied to an unweighted reading.
- Playback: starting the recorder monitor, an editor audition or the composer pauses the mini
  player (and each other); while the recorder has the microphone open, nothing else plays.
- Shared Pool sync keeps one Item id on the device and in the pool (`PUT /api/v1/pool/items/{itemId}`
  creates or updates it), so syncing again no longer duplicates Items. Each device records the
  state it last agreed with the pool, field by field (title, summary, visibility, language, tags,
  rights, locations): a field changed only in the pool is pulled, a field changed only on the
  device is pushed, and a field changed on both sides is listed for the user to keep either
  version. A pool change that would remove exact geometry from the device is held as a conflict.
  Only metadata syncs; audio and attachments stay on the device. Pulled Items no longer carry
  `cesta:poolSourceId`.
- Shared Pool privacy: by default a location is sent with its public geometry and public label
  only, and locations hidden from the public are not sent; "Share exact locations, accuracy and
  location notes" sends them for the participant's own Items. Private Items are never sent. Items
  owned by other participants are kept as the pool holds them.
- Workshop codes are stored in PostgreSQL as SHA-256 hashes (migration `0008_shared_pool.sql`)
  instead of in server memory. A code expires (8 hours by default), has a use limit (40 by
  default), can be revoked, and stops working when its issuer is no longer an administrator or
  coordinator. Joining again from the same browser reuses the participant without using up the
  code. Failed joins are limited to 10 per client address in 10 minutes (`429` with
  `Retry-After`); `CESTA_TRUST_PROXY_HOPS` tells the API how many proxies to trust.
- Settings → Shared Pool: coordinators sign in with an invitation token, and only administrators and
  coordinators see "Generate join code & QR". The QR code and join link use
  `CESTA_PUBLIC_APP_ORIGIN`; without it only the code is shown. A join link opens Settings. An
  expired or rejected session is removed from the device with a "Join again" prompt. The
  PostgreSQL store for these changes has not been run yet.
- Hosted Items may be media-only: migration `0009_media_derived_kind.sql` adds `media` to the
  `derived_kind` check, which refused them before.
- Hosted attachments: `POST /api/v1/items/{itemId}/attachments` stores a JPEG, PNG, WebP or PDF of
  at most 25 MiB, recognised from its bytes. Images are stored without EXIF, XMP, IPTC and text
  blocks or trailing data (pixels are not re-encoded), so a photo's GPS position does not reach
  the server copy. New attachments are visible to the Project; only attachments marked public, on
  published public Items that allow publication, are served by
  `GET /api/v1/public/attachments/{id}/content`, which does not name the file. Attachments can be
  updated or removed; the stored bytes are kept. Objects are mapped in `cesta.attachment_objects`
  under row-level security (migration `0010_item_attachments.sql`). The browser pool client does
  not upload attachments yet.
- Coordinators can sign in again after the 12-hour session without a new invitation: signing in
  with an invitation registers the browser's device key (stored as a hash, scoped to the Project,
  migration `0011_session_renewal_keys.sql`), and Settings → Shared Pool shows "Sign in again on
  this device". The key lapses 30 days after its last use, and stops working after "Disconnect &
  stay local" while signed in, when the user is disabled, or when the membership ends.
- The API sends CORS headers only to the origins in `CESTA_CORS_ORIGINS` (for example the
  desktop app's `tauri://localhost`); the bundled web app is same-origin and needs none.
- The standard Caddy CSP allows the place-search (Nominatim) and BirdNET model hosts, as the LAN
  one already did; a test now checks both against the hosts the app calls.
- Map queries accept a viewport that crosses the antimeridian (`west > east`) in the hosted API,
  PostgreSQL and the shared geometry test; a place-search box across it stays one continuous range.
- `dataset.zip` is built once per dataset content and served with an ETag (`304` on
  `If-None-Match`); downloads are limited to 30 per client address in 10 minutes (`429` with
  `Retry-After`). The archive holds metadata only (JSON, CSV, GeoJSON) and is not streamed.
- Licences: sidecars, Project bundles, CSV exports, the Acousmata payload and hosted writes carry
  licence identifiers, reading older display spellings as identifiers; custom licences stay as
  written. The public dataset adds `licenseLabel` (en, es) next to the identifier and the public
  CSV a `license_label` column. Stored records are not rewritten.
- The API and worker no longer depend on the test fixtures package at runtime, and the API no
  longer starts with a seeded in-memory store when no workflow is given.
- CI runs the PostgreSQL integration tests against a PostGIS service and fails if the database is
  missing, instead of skipping them.
- Desktop updates: Settings shows "Desktop updates", with a check button, and Cesta checks once,
  quietly, at startup. A found update is announced and shown with its version and notes; it is
  installed only when the user chooses "Install and restart". An unreachable update server is
  logged and shown as a neutral offline note. Browser and hosted runtimes show no update control.
- Desktop recordings, attachments and complete-bundle files reach the Library in 4 MiB chunks,
  hashed on arrival, instead of one in-memory copy of the whole file. Attachments are limited to
  256 MiB; HEIC and HEIF photos are accepted; file names keep accents and other scripts (only path
  separators, control characters and characters reserved by file systems are replaced).
- The desktop Library imports complete Project bundles: each audio and attachment payload is
  checked against the SHA-256 its record declares and kept in `objects/sha256/`.
- Desktop recorder takes keep the same capture details as in the browser: microphone label, level
  statistics with their weighting, and the SPL offset in force.
- Desktop media access: the asset scope covers `derivatives/` and `objects/sha256/` only, and a
  record's file is shown only when it is that record's own object (matching SHA-256) or inside its
  own Asset's derivatives folder.
- The desktop CSP allows the place-search and BirdNET model hosts and HTTPS Shared Pool servers,
  whose addresses are entered at run time. `Info.plist` declares why Cesta asks for location.
- Removing an Item now says what happens: the desktop Library archives it (the record and files stay
  in the Library folder, marked as deleted); the browser profile deletes it and its stored files.
- The desktop Library stores licences as identifiers on ingest and on each sidecar save, and new
  imports without a licence get `all-rights-reserved`.
- The desktop exports complete Project bundles, reading each file from the Library; leftover
  partial uploads from an interrupted session are removed when the Library opens.
- Browser renders read a PCM or float WAV source in slices instead of decoding the whole file with
  `decodeAudioData`, when no sample-rate change is needed (other sources still use the browser
  decoder).
- Public Item and Project pages serve the licence as an identifier with its label, also for records
  stored before identifiers (normalised on read; nothing is rewritten in storage).
- Desktop release workflow: it requires a successful CI run on the tagged commit, agreement between
  the tag and every version source, a CHANGELOG section for the version (used as release notes and
  update notes), the signing key, and the `.dmg`, update tarball, signature and `latest.json`; it
  never cancels itself mid-release. Actions are pinned by SHA and the Rust toolchain by
  `rust-toolchain.toml` (1.100.1). Builds are Apple silicon (arm64) only and ad-hoc signed; see
  `docs/operations/desktop-release.md`.
- BirdNET analysis runtime: TensorFlow.js 4.22 is loaded on first use (a separate chunk; nothing
  loads until an analysis runs), with the model's spectrogram layer and its STFT on WebGL and on
  the CPU. The model and the area model load from the verified cache. Under Node on the CPU backend
  the pinned model has found the expected species in two public recordings (Eurasian Blackbird,
  European Robin). It has not yet run in a browser or the desktop webview, so Analyze stays hidden.
- BirdNET accounts are attributed to a BirdNET actor, not to the person who ran the analysis (who
  is recorded as responsible in the provenance). Adding a machine Listening Record attributed to
  its own responsible user is refused; stored records are left as they are.
- Map picker: edit routes and areas as well as points (draw them vertex by vertex), and keep a
  location's bounding box and altitude when it is edited. A public-only location stays public-only
  until an exact point or shape is placed. A route or area publishes as drawn only with Exact
  privacy; a public zone reviewed in the Map view is kept while the shape is unchanged and dropped
  when it changes.
- Place search: typed coordinates accept integer or decimal DMS seconds, hemisphere letters before
  or after the value, and labelled `lng … lat …` in either order (unlabelled pairs are read as
  latitude, longitude). Settings has a self-hosted endpoint; only `https` addresses (plain `http` on
  this computer) without credentials are stored or queried. The settings text states Nominatim's
  usage policy.
- Study: imported exercises are checked field by field, invalid ones are listed with the reason,
  and an exercise whose id already exists is replaced only after asking. New exercise ids use
  `crypto.randomUUID`. The exercise timer counts wall-clock time. Escape, the backdrop or the close
  button ask before discarding a typed response. A record made from a custom exercise carries the
  exercise's text, so exports keep it. Stored exercises an older version wrote are kept on save even
  when they no longer pass the check.
- Item editor: one localized message for an Item saved elsewhere (another tab or window), also when
  the save itself reports the conflict; errors while saving a location are shown. Every metadata
  change records the editing person's actor id (`updateItem` now requires it, and imports pass the
  recordist's actor id). The schema version shown in Settings and written into public datasets
  comes from `CESTA_SCHEMA_VERSION`.
- Dates: Home, Library and Timeline sort by the capture time someone entered, then the recording's
  embedded time, the first listening and creation. Editing a capture time keeps the zone it was
  recorded in, and the editor shows that zone.
- Attachments: documents can be opened and downloaded; making an attachment public asks first; the
  256 MiB limit applies in the browser too, before anything is stored.
- Mini player: changing the volume no longer unmutes; mute and volume go through the Web Audio gain
  when it is in use; a speed that is not on the list keeps its place when stepping; seeking is
  offered only once the media reports its length, over that length; `crossOrigin` is set only for
  sources on another origin.
- Custom exercises keep their English and Spanish text separate. The form saves what you write as
  the version in the current interface language and keeps the other language as it was; a
  language not written yet is shown in the other one. Exercises imported with one language no
  longer get that text copied into the other. Exercises saved earlier keep their copied text.
- English dates, times and numbers in the recorder and Settings use the same English (UK) format as
  the rest of the interface; a new field recording is titled with a 24-hour time in English.
- All interface text now comes from the `@cesta/i18n` dictionary: 840 inline language branches
  and 100 calls to a local map helper became about 820 new dictionary entries. `translate()`
  fills named `{placeholders}`, and a lint rule refuses new inline language branches. The Item
  editor labels location roles with the same words as the map.
- Startup loads less. The Study, recorder and Settings views were pulled into the startup chunk
  through the UI package's index; they now load when first opened. The public project page is its
  own entry, so a visitor no longer downloads the archive application.
- The JSON Schema validators load on the first validation (a sidecar or bundle import, an export,
  or opening a desktop Library) instead of at startup. `@cesta/schemas` validation and
  `deserializeItemSidecar` are now asynchronous.
- Library, Sounds, Listening and the timeline render each row as a memoised component, so selecting
  a row or showing a notice re-renders only the rows that changed. The timeline shows 60 events at
  a time with a "show more" button, like the archives; it rendered every Item at once.
- Composer playback no longer re-registers each cue's audio element on every playhead update (30
  times a second). Each re-registration disconnected the element's Web Audio gain and pan routing,
  which a browser does not let an element join again. Clips, track headers, automation lanes and
  archive entries are memoised and only re-render when their own data changes.
- The Item editor's attachment strip and the attachments panel's image list are computed once per
  change of the attachments instead of on every render.
- The web archive has a web manifest and a service worker, so it can be added to a phone's home
  screen and opens without a connection. The service worker stores the application files (about
  1.8 MB) on first visit and the map and BirdNET runtimes when they first load; it never stores API
  responses or media. Public project pages do not register it.
- Stylesheets: eight `!important` declarations (file list, listening form, mobile Library table,
  map legend, selected composer clips and silences) were replaced by selectors that win on their
  own. The remaining fifteen are the screen-reader-only utility, the reduced-motion override and
  the keyboard focus ring; a test keeps it that way.
- Workshop join QR codes scan now. The encoder wrote the 15 format bits in reverse order, so a
  reader found no valid error-correction level and mask, and versions 7 and 8 also lost the two
  alignment patterns that sit on the timing lines. Every QR code shown before this change was
  unreadable. The encoder now also chooses the data mask with the lowest ISO/IEC 18004 penalty
  instead of always using mask 0. A test decodes versions 1–8 and all eight masks with a real
  decoder (jsQR); no phone camera has scanned one yet.
- Keyboard and screen readers: the image lightbox, the EQ and the Study dialogs keep focus inside
  while open, close on Escape and return focus to where it was, like the other dialogs; with two
  dialogs open only the inner one answers. The recorder announces when it starts, pauses and stops
  and each marker it drops, keeps keyboard focus on the transport as its buttons change, and moves
  it to the review heading when a take stops; the marker field has a label. The map picker's
  point, route and area choice moves with the arrow keys, and a centre mark with a "place point at
  map centre" button lets a keyboard place points, routes and areas (focus the map, move it with
  the arrow keys). The recorder's live display draws at the screen's pixel density.
- Tests: the recorder flow in a DOM (record, the leave guard, stop into review, an interrupted take
  offered again after a reload and rebuilt from its stored chunks), a browser archive exported as a
  complete bundle and imported into a clean profile (records, audio and an attachment; a second
  import adds nothing), the API's refusals without a valid session and its production
  configuration checks, metadata precedence, dictionary text, and the desktop updater adapter.

## 0.1.1

- Keep viewport results and GeoJSON exports aligned across the antimeridian. Rebuild the native
  public spatial index using the same grid and visibility rules as the browser.
- Reject Project bundles that contain audio bytes in the metadata-only import workflow.
- Recover pending edits from the current tab even when another tab has a damaged recovery entry.
- Preserve unsaved Item edits across navigation and warn before leaving the page.
- Release browser audio URLs when attachments are removed and restore session playback in the
  desktop browser preview.
- Keep invalid public project links out of the local workspace, and revalidate published audio
  permissions on subsequent requests.
- Require checksums for the entire hosted backup, verify archive readability before restore, and
  restore the database in a single transaction.
- Update the locked `cookie`, `minimatch`, and `cross-spawn` dependencies to patched versions.

- Reconcile atomic Project bundle restoration with the current workstation:
  commit new Item rows and local archive metadata in one SQLite transaction,
  with revision and active Library checks across browser and native adapters.
- Migrate legacy local archive metadata once, preserve divergent mirrors in
  backups and restore authoritative mirrors on reopen after interruption.
- Release the final Library ownership lock explicitly under the owner registry
  mutex, including when a media child retains a duplicate descriptor.
- Cover inherited-descriptor lock release, concurrent reopen, import conflicts,
  rollback on mirror failure and the metadata crash window with regressions.

## 0.1.0 - 2026-08-11

- Establish the Cesta Milestone 0–1 monorepo.
- Add domain invariants, schemas, sidecars, fixtures, and the bilingual library prototype.
- Add the Milestone 2 Tauri shell, portable SQLite library, immutable audio ingestion, extractor
  evidence, generated listening derivatives, persisted jobs, and capture-context review.
- Add Milestone 3 multiple attributed listening records, actor-kind and agent-provenance fields,
  listening dates and places, explicit epistemic status, and comparison without account merging.
- Add time-coded annotations with waveform markers, validation against known asset duration,
  browser and sidecar round trips, and normalized SQLite persistence and recovery.
- Add the Milestone 4 MapLibre spatial browser with clustered points, areas, routes, synchronized
  viewport results, location-role and geometry filters, and exact/public visibility controls.
- Add independent point, polygon, and route editing, 2 km public-area generalization, hidden-public
  enforcement, and scope-specific GeoJSON viewport export.
- Normalize locations in SQLite and add separate exact and public R-Tree indexes so native viewport
  queries narrow candidates without scanning or hydrating the complete library.
- Add the Milestone 5 Fastify/OpenAPI 3.1 hosted API with one-use invitations, hashed bearer
  sessions, project roles, server-side filters, review/publication transitions, and audit history.
- Add streaming multipart upload verification, a root-confined filesystem object-store adapter,
  immutable content-addressed originals, permission-checked streaming, and queued audio jobs.
- Add PostgreSQL 18/PostGIS migrations with indexed normalized filters, separate public and exact
  geometry tables, separate original-object references, least-privilege runtime roles, and RLS.
- Add a PostgreSQL worker using `FOR UPDATE SKIP LOCKED`, plus honest validation and sidecar-contract
  handlers that leave unsupported derivative jobs queued for later processing profiles.
- Add a single-node Compose profile with PostGIS, API, worker, Caddy/HTTPS, mounted object storage,
  and scheduled database and media backups.
- Add an end-to-end hosted acceptance test proving contributor upload, facilitator review,
  coordinator publication, public/original privacy, spatial scope isolation, audit events, and
  desktop/server sidecar parity.
- Add Milestone 6 recorder-folder batch import with shared Activity/walk assignment, inherited
  tags, municipality, visibility, rights, provenance, and per-file title exceptions.
- Add a readiness inbox, bulk metadata editing, retained failed-job requests, and local/hosted
  processing retry workflows.
- Add bilingual Project and metadata-template configuration, submission/publication requirements,
  controlled-vocabulary contracts, and rights/consent readiness validation that leaves draft
  capture permissive.
- Add hosted Activity, Project Template, atomic bulk-update, and retry API contracts with indexed
  PostgreSQL storage and row-security policies.
- Replace unpaired backup files with checksummed database/object bundles, add an explicit-target
  guarded restore command, and verify it against a clean PostgreSQL 18/PostGIS 3.6 instance.
- Add Milestone 7 deterministic complete/metadata-only Project ZIP bundles with canonical sidecars,
  CSV, GeoJSON, explicit omissions, per-file SHA-256 manifests, safe-path validation, and
  conflict-preflighted clean-install import.
- Add static public JSON/CSV/GeoJSON/ZIP datasets whose projection permits only publication
  geometry, public listening records, and ready `web_preview` or `excerpt` derivatives.
- Add unauthenticated read-only Project, Item, dataset, and safe derivative endpoints with partial
  PostgreSQL indexes and public RLS policies that leave originals and exact locations protected.
- Add reusable public player and lazy-loaded MapLibre Project components plus a responsive
  `/public/projects/{project-id}` browser entry point.
- Add Milestone 8 versioned audio edit recipes for trim, fades, gain, channel selection, mono
  downmix, peak normalization, and two-pass loudness normalization, with validation that keeps
  normalization last and sources immutable.
- Add a lazy-loaded waveform-region editor with precomputed envelopes, undo/redo, recipe-version
  comparison, original/rendered bypass, output controls, and render progress.
- Add real desktop-native and hosted-worker FFmpeg renderers that verify the source checksum before
  and after processing and attribute each edited derivative to its source Asset, recipe, tool
  versions, checksum, and technical output.
- Add normalized SQLite and PostgreSQL recipe/lineage persistence, authenticated recipe/render API
  routes, restricted worker writes, and acceptance tests covering immutable originals, attributed
  output, bypass, and version comparison.
- Add Milestone 9 Akousma 1.6 import/export with conservative rights and location mapping, complete
  unknown-envelope preservation, and distinct human, collective, agent, and hybrid provenance.
- Classify imported accounts from `auditum.listenings[].listener_type`, keep machine-authored
  accounts immutable and free of false structured `heard` claims, and save locally owned human
  edits as linked additive revisions.
- Add optional Agent Identity and revisioned Project research-policy contracts with deny-by-default
  external processing and capability, runtime, Agent, and Item-level permission checks.
- Add the authenticated stateless research MCP/API prototype, six permission-filtered Cesta tool
  declarations, and a default host that exposes no tools until a deployment supplies an authorized
  Agent binding.
- Add a declarative plugin interface whose manifests are validated and registered disabled, without
  loading or executing plugin code.
- Keep listening-only Items fully usable without placeholder audio or an artificial timeline.
- Redesign the interface in the oída visual language: one flat surface on a shared grey/charcoal
  palette, hairline separation instead of cards, borderless fills for every control, uppercase
  monospace micro-labels for metadata, and a system font stack with no bundled webfonts.
- Add light, dark, and system appearance with a persisted preference, and keep MapLibre layer paint
  in step with the active theme.
- Add in-app microphone recording on desktop and mobile web: level metering, elapsed time, take
  review, and a real capture timestamp. Native runtimes stage the take inside the active Library so
  it enters the same ingestion pipeline as imported audio (immutable original, checksum, extractor
  evidence, previews) instead of being kept as a browser-session reference.
- Reach every navigation section on narrow screens through an overflow sheet.
- Fix situated timestamps: capture and listening events now record the viewer's real timezone
  instead of a hardcoded `America/Bogota` offset, new Items default to the current time, editing a
  listening record keeps its original `listenedAt`, and saving metadata no longer discards a known
  capture UTC.
- Fix the same original failing to import into a second Item by scoping audio-asset identity per
  Item, and allowlist fade curves before they reach the FFmpeg filtergraph (mapping the domain's
  `linear` to ffmpeg's `tri`).
- Fix map drawing being cancelled by panning or zooming, map data dropped while the style loads,
  and library inspector selection escaping the active filters.
- Harden the hosted worker: transient queue failures no longer end the process, abandoned leases are
  requeued, stale settles cannot clobber a retried job, verified originals leave `processing`, and
  only handled job types are queued.
- Validate repeated related-record IDs, unique tags, and whole-millisecond timecodes in the domain
  so exported sidecars stay re-importable; clamp public point generalization to WGS84 bounds; drop
  stale inherited rights provenance when an Activity no longer sets them.
