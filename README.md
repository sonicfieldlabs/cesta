# Cesta

**A Digital Listening Workstation for sound, place, memory, and attention.**

Cesta is open-source infrastructure for gathering, describing, listening to, organizing,
mapping, preserving, and exporting sounds and listening records. Audio and listening are
separate, related first-class records: an Item may contain audio, listening records, or both.
The workstation adds a second, non-destructive layer in which text, listening accounts, sound,
and intentional silence can be arranged together as a time-based Listening Score.

Cesta is **local-first and account-free by default**: open the desktop or web workstation
directly without registration, passwords, or a cloud server. Core architecture and persistence
boundaries are documented in [`docs/architecture/overview.md`](./docs/architecture/overview.md),
[`docs/architecture/listening-workstation.md`](./docs/architecture/listening-workstation.md),
[`docs/architecture/local-identity.md`](./docs/architecture/local-identity.md), and the
[cold backup and restore procedure](./docs/architecture/local-backup-restore.md).

For classrooms, field workshops, and collectives, an optional **Shared Pool (Local Network /
Self-Hosted)** stack (Node + PostgreSQL/PostGIS + Caddy local HTTPS) enables QR-code workshop
joining, controlled review/publication, and public map/player exports with zero cloud vendor
lock-in — see [`docs/lan-workshop-hosting.md`](./docs/lan-workshop-hosting.md).

## What works

- **Field Recorder & Bioacoustics:** capture lossless 16-bit PCM WAV directly in the browser or
  desktop app via AudioWorklet with an A-weighted level (IEC 61672 curve, approximate; not a
  calibrated sound level meter) and `Leq`, `Lmax`, `L90` statistics, per-mic SPL calibration
  offsets, live spectrogram/oscilloscope, and real-time field markers. A BirdNET 2.4 weights
  manager downloads and verifies the model (SHA-256) on demand; analysis is not yet available.
- **Attachments, Rich Metadata & Non-Destructive Audio Editing:** attach images, PDFs, field
  sketches, and notes alongside audio; author versioned non-destructive edit recipes (trim, fades,
  gain, and parametric EQ (high-pass, peaking bands, low-pass) with live auditioning and browser/native rendering); and listen
  across views with the persistent MiniPlayer queue.
- **Listening Exercises & Study Lexicon:** practice 15 canonical bilingual (EN/ES) listening
  exercises grounded in published listening literature with exact citations, create/import/export
  custom facilitator exercises, consult an offline 28-term bilingual Study Lexicon, and save
  guided reflections directly into the Library.
- **Privacy-Aware Spatial Browser, MapPicker & Public Embeds:** search local archive places and
  parse decimal/DMS/`geo:` coordinates offline (with explicit opt-in online geocoding against
  public Nominatim or a self-hosted endpoint set in Settings), pin exact points or draw routes and
  areas alongside live generalized public grid cells, and publish embeddable Public Maps and
  Public Players with playback speed controls, tag filters, and archival citations.
- **Shared Pool (Local Network / Self-Hosted):** connect optionally to a local Wi-Fi or self-hosted
  pool via short Workshop Join Codes and offline-generated SVG QR codes, and sync Item metadata by
  id with per-field conflict review. Private items stay on the device, and only public location
  geometry is shared unless the participant chooses otherwise. Implemented and unit-tested; not
  yet run in a workshop between devices.
- Open a workstation Home that frames composition through sound, place, memory, and attention and
  links directly to Composer, Sounds, Listening Records, Notes, and Study.
- Author a Listening Score through three semantic track types: Text cues reference shared Notes,
  Listening cues reference current Listening Records, and one or more Sound tracks reference Audio
  Assets with source ranges and fades. The cues do not copy or mutate their archive sources.
- Mix multiple Sound tracks with channel mute, solo, volume, stereo pan, metering, and editable
  volume/pan automation lanes. Automation is portable score data and playback evaluates it against
  the continuous playhead.
- Place coded-silence intervals on the score. During Showcase they explicitly override overlapping
  sound; ordinary gaps with no audible Sound cue remain natural silence. Neither kind of silence is
  skipped by the continuous playhead.
- Preview active Note text and Listening Record accounts in Showcase while sound enters and leaves
  the same continuous timeline.
- Create a Note from Composer and use the same record in the Notes archive and Text lane; deleting a
  Note also removes Text cues that reference it.
- Browse a dedicated Sounds archive and a dedicated Listening Records archive. The latter keeps
  current human and machine-authored accounts separate and supports authorship, exact actor kind,
  Project, tag, listening/creation date, and date-range filters.
- Use Study to search the selected local archive, inspect declared technical evidence separately
  from interpretive Listening Records, and see honest unconfigured states for Sonic Field,
  Lexicon, Vault, and Library research connections.
- Use Settings to inspect the declared runtime profile and version, archive and workstation counts,
  preserved-original size, processing-queue state, storage boundary, integration availability,
  language, and appearance.
- Open the local archive directly without registration, email, password, or a server. Optional
  Attribution settings provide a name for new records and exports; there are no local account
  roles, connections, login/logout controls, or artificial per-account quotas.
- Preserve existing author and actor IDs when migrating old local profiles. Fresh installations
  use a separate local contributor so example recordings retain their original attribution.
- Export a versioned `.cesta-score.json` reference package containing the score, its track mixer and
  automation data, playback-only cue state, and the Note, Listening Record, and Audio Asset
  references it uses.
- Browse and filter seeded recording-only, listening-only, and mixed Items.
- Open and edit Item metadata through a repository boundary.
- Create a listening-only Item without placeholder audio.
- Add multiple attributed listening records while preserving each author, actor kind, date,
  listening place, and epistemic status. Machine accounts are immutable; edits to the current
  locally owned human account create a linked revision instead of rewriting history.
- Attach point or range annotations to an audio asset and retain their exact record and time range
  across browser, sidecar, and SQLite reloads.
- Compare listening records for one Item without merging or ranking their accounts.
- Attach or remove audio files stored in the browser profile (IndexedDB); the browser can still
  clear them, so a complete Project bundle is the way to keep a copy.
- Preserve distinct capture and listening locations.
- Browse the current map viewport through synchronized MapLibre geometry and Item results.
- Filter mapped records by location role and geometry type, with clustered points plus polygon and
  route rendering.
- Draw and revise point, polygon, and route geometry without collapsing exact and public assertions.
- Hide or generalize a public location without changing its restricted exact geometry.
- Export the current exact or public map viewport as GeoJSON; hidden public locations are omitted.
- Export a validated Cesta sidecar and re-import it without changing stable IDs.
- Switch between English and Spanish interface foundations.
- Play the repository's synthetic demo audio with its generated waveform and spectrogram.
- Choose a portable Cesta Library folder in the Tauri desktop app.
- Preserve an audio original under its SHA-256, then re-verify the source and stored bytes.
- Persist normalized Item, Audio Asset, Capture Event, Listening Record, Annotation, derivative,
  Location, job, and audit data in SQLite.
- Query exact and public viewport candidates through separate SQLite R-Tree indexes before precise
  client-side geometry intersection, without loading the complete native library.
- Accept one-use, expiring invitations and store only SHA-256 hashes of invitation and session
  bearer tokens.
- Enforce administrator, coordinator, facilitator, contributor, cataloger, and viewer roles in the
  hosted workflow and PostgreSQL row-security layer.
- Stream multipart upload parts into a root-confined object-store adapter, then re-check total size,
  SHA-256, and sniffed audio type before promoting an immutable original.
- Submit contributor drafts, record facilitator reviews, and permit publication only to a
  coordinator or administrator after affirmative rights and consent checks.
- Return a reduced member/public projection with no original object key, raw extraction report,
  private notes, user IDs, or exact-only geometry.
- Filter hosted Items by project, text, status, visibility, owner, tag, update date, location role,
  and PostGIS viewport without exposing exact spatial matches to reduced roles.
- Queue database-backed worker jobs with non-blocking `SKIP LOCKED` claims and retain audit events
  for invitation, creation, upload, review, and publication decisions.
- Export the same canonical Cesta sidecar shape from desktop and hosted workflows.
- Retain raw ffprobe and MediaInfo reports, including explicit tool-unavailable evidence.
- Import a recorder folder as one batch, assign its Items to a shared Activity/walk, inherit
  defaults with provenance, and edit per-file title exceptions.
- Keep incomplete drafts permissive, then enforce configured bilingual metadata, rights, and
  consent rules at submission or publication.
- Select incomplete records for atomic hosted or sequential local bulk metadata edits and retry
  failed processing jobs from retained requests.
- Configure bilingual Project and template labels, field visibility, readiness phase, editor role,
  location privacy, and publication safeguards.
- Produce checksummed database/object backup bundles and restore them through an explicit-target,
  empty-object-directory guard verified against a clean PostGIS instance.
- Export a complete or explicitly metadata-only Project ZIP with canonical metadata, CSV,
  GeoJSON, a per-file SHA-256 manifest, and stable identifiers.
- Validate all bundle paths, declared files, relationships, identifiers, sizes, and checksums before
  committing an import; reject identifier conflicts rather than overwriting an existing archive.
- Download a static public dataset as JSON, CSV, GeoJSON, or a checksum-verified ZIP containing
  only publication geometry and ready `web_preview`/`excerpt` derivatives.
- Read published Projects, Items, safe audio derivatives, and public datasets through auth-free
  `/api/v1/public` endpoints guarded by the same projection and PostgreSQL row policies.
- Embed a responsive public recording catalog, lazy-loaded publication map, and HTML audio player
  at `/public/projects/{project-id}`.
- Generate a listening preview, multi-resolution waveform peaks, waveform image, spectrogram,
  and technical analysis with FFmpeg.
- Author and version non-destructive trim, fade, gain, channel, downmix, peak-normalization, and
  loudness-normalization recipes without modifying the source Asset.
- Compare recipe versions, bypass the rendered derivative to hear the original, and render through
  the desktop-native or hosted FFmpeg worker with progress and complete derivative lineage.
- Review automatic technical metadata and edit human capture context without collapsing their
  provenance.
- Exchange human or machine Listening Records through Akousma 1.6 envelopes, classifying them from
  auditum listener types while retaining actor kind, execution provenance, unknown source fields,
  additive human revisions, and explicit location scope. Machine-authored accounts remain immutable
  and cannot use the structured `heard` status for machine inference or measurement.
- Model optional Agent Identities and Project research policies that require explicit capability,
  runtime, and Item machine-processing permission.
- Serve a stateless authenticated MCP endpoint whose default host exposes no tools, and validate
  disabled-by-default plugin declarations without loading executable code.
- Exercise domain, schema, repository, export, API, and UI tests.

## Run locally

Browser requirements: Node 22.12+ and pnpm 10+. Native development additionally requires the
current stable Rust toolchain, FFmpeg/ffprobe, Tauri 2 platform dependencies, and optionally
MediaInfo. When MediaInfo is absent, Cesta retains an explicit unavailable report rather than
inventing values.

```bash
pnpm install
pnpm dev
```

The default web client runs at `http://localhost:5173`. Other useful commands:

```bash
pnpm dev:desktop
pnpm dev:desktop:web
pnpm dev:api
pnpm check
pnpm check:native
pnpm --filter @cesta/desktop build:tauri
```

`pnpm dev:desktop` opens the Tauri distribution. `pnpm dev:desktop:web` runs its explicit browser
design-preview mode at `http://127.0.0.1:5174`; that preview demonstrates interaction with the
committed synthetic fixture but does not claim to copy files or invoke native tools.

The native build command produces a locally ad-hoc-signed macOS app and DMG. A public release
still requires an appropriate Developer ID identity and Apple notarization.

The browser preview uses an OpenFreeMap style by default, so its contextual base tiles require a
network connection. Cesta geometry and metadata remain local, and hosts can supply a MapLibre style
object or URL through `mapProvider`, including a blank or locally served offline style.

## Run the hosted profile

The single-node pilot requires Docker with Compose. Copy `.env.example` to `.env`, replace both
placeholder secrets, and keep `.env` untracked. Generate the bootstrap invitation token once with
`openssl rand -base64 48`.

```bash
cp .env.example .env
docker compose config --quiet
docker compose up --build
```

With the default local address, the web client is served at `http://localhost` and the API contract
at `http://localhost/api/v1/openapi.json`. Accept the bootstrap invitation through
`POST /api/v1/auth/invitations/accept` using the token configured in `.env`; the returned bearer
session is the first administrator session. A real DNS name in `CESTA_SITE_ADDRESS` lets Caddy
obtain and renew HTTPS certificates automatically.

The hosted administration surface is currently API-first. The browser client remains the shared
local/fixture interface until its later HTTP repository adapter is wired to these endpoints. See
[`docs/architecture/hosted-deployment.md`](./docs/architecture/hosted-deployment.md) for bootstrap,
role, and deployment details, and
[`docs/operations/backup-restore.md`](./docs/operations/backup-restore.md) for the tested recovery
runbook.

## Repository map

- `apps/web` — browser client.
- `apps/desktop` — Tauri 2 shell and shared React surface.
- `apps/api` — authenticated Fastify `/api/v1` hosted workflow.
- `apps/worker` — PostgreSQL-backed worker claim and settlement loop.
- `packages/domain` — entities, stable IDs, invariants, revision behavior, Workstation Notes, and
  Listening Scores.
- `packages/schemas` — JSON Schema 2020-12 validation.
- `packages/client` — repository and local-library capability interfaces plus browser/native adapters.
- `packages/export` — sidecars, deterministic project bundles, tabular/geospatial exports, public
  datasets, checksum validation, and conflict-safe import preflight.
- `packages/integrations` — Acousmata exchange, research MCP, and declarative plugin contracts.
- `packages/server` — hosted authorization, privacy projection, storage, PostgreSQL, and workflow
  adapters.
- `packages/ui` — shared accessible React interface, including workstation archives, Composer,
  Showcase, Notes, Study, local Attribution, and Settings.
- `schemas` — canonical schemas and examples.
- `fixtures` — legal synthetic demo media and seed records.
- `docs/adr` — implementation decisions.
- `crates/desktop-native` — narrow, testable Rust library for SQLite, files, hashes, extractors,
  and derivatives.
- `deploy` and `compose.yaml` — PostGIS migrations, container builds, Caddy, scheduled backups, and
  guarded restoration.

## Status and data boundary

The Tauri distribution stores a selected library locally as SQLite, JSON sidecars,
content-addressed originals, versioned edit recipes, and reproducible derivatives. It does not
mutate the selected source audio. The browser preview remains backed by browser local storage and
synthetic fixtures only; it simulates the edit-render lifecycle for interface evaluation and does
not claim to create an FFmpeg file.

In the current release, Workstation Notes, Listening Scores, track mixer/automation data, and playback-only cue
state are UI-local metadata.
The browser stores them in one versioned `localStorage` envelope and can read the preceding split
Workstation keys plus earlier browser Notes and Composer payloads; if browser storage is unavailable
they last only for the current page lifetime. This workstation state is not yet written to native
SQLite, canonical Cesta sidecars, PostgreSQL, or a synchronization service. A score export is an
explicit reference package, not an audio render or a guarantee that referenced media will exist on
another device.

The hosted profile stores normalized records in PostgreSQL/PostGIS and immutable bytes in the
configured object-store root. Exact geometry and original object keys live in RLS-protected secret
tables separate from public projections. No analytics, AI model, external research runtime, plugin
executor, or external identity provider is required.

See [`docs/architecture/portable-exports.md`](./docs/architecture/portable-exports.md) for bundle
contents, verification order, public-data allowlists, and embed endpoints.
See [`docs/architecture/research-integrations.md`](./docs/architecture/research-integrations.md)
for Acousmata mapping, processing permissions, MCP activation, and the plugin boundary.
See [`docs/architecture/listening-workstation.md`](./docs/architecture/listening-workstation.md)
for score semantics, Showcase behavior, shared Notes, archive surfaces, and current persistence limits.

## License

Application code is licensed under AGPL-3.0-or-later. Documentation is intended for CC BY 4.0;
fixture-specific licensing is recorded beside each fixture. This is an engineering selection
from the supplied plan and should receive institutional and dependency review before release.
