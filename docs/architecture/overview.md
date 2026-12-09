# Architecture overview

Cesta uses one TypeScript domain and sidecar contract across local and hosted distributions. The
Tauri desktop client adds a narrow Rust adapter for durable local files, SQLite, hashes, and media
tools. The hosted profile adds a Fastify boundary over the same domain and serializer, with
PostgreSQL/PostGIS, a private object store, and a database-backed worker queue.

Milestone 6 keeps batch behavior above those adapters. The shared client helper orders a recorder
folder and isolates per-file failures; domain operations apply Activity inheritance, explicit bulk
exceptions, provenance, and Project Template readiness. Local retry reconstructs a native attempt
from its persisted request, while hosted bulk updates and retries remain transactional and
role-constrained in PostgreSQL.

Milestone 7 adds two outward-facing paths without weakening the archive boundary. Private Project
bundles preserve the full graph and can include verified managed bytes; public datasets are built
from a smaller projection that cannot represent originals, exact-only geometry, private listening
records, or internal rights notes. The public map is loaded as a separate browser chunk and renders
only that publication projection.

Milestone 8 keeps edits inside the same provenance graph. Ordered, versioned recipes refer to an
immutable source Asset; every render creates a separately hashed `edited_derivative` that refers
back to both the source and recipe. The waveform editor is lazy-loaded and uses precomputed peaks,
so opening an Item does not decode its complete original. Tauri renders through the Rust native
boundary, while the hosted API queues the same recipe for a restricted FFmpeg worker.

Cesta has an optional research boundary. Acousmata exchange, Agent Identity, external
processing policy, stateless MCP, and plugin declarations live in `@cesta/integrations` and the
shared domain/schema packages. They do not sit on the core repository path. The hosted MCP route
therefore advertises no tools by default; an installation must bind an authenticated agent and
enabled Project policy before supplying a host implementation.

The Digital Listening Workstation adds a reference-oriented composition layer above the same
archive. A Listening Score arranges shared Workstation Notes, current Listening Records, and Audio
Assets on separate Text, Listening, and Sound lanes, including multiple Sound tracks with portable
volume/pan mixer and automation data. Coded silence remains an explicit interval on the continuous
timeline rather than a media object. Score arrangement never rewrites its source records, while
cue-only preview and normalization state remains outside the archival score.

The first identity slice adds a versioned local account/session adapter in front of the shared
interface. Its active `UserProfile` supplies ownership and creator IDs, while the profile's distinct
actor ID supplies Capture and Listening attribution. Quota checks and local login are UX guards,
not remote security claims. Item and Project exports can include a reduced public attribution
snapshot; private account fields stay outside the sidecar. A hosted identity repository will replace
this adapter without changing the profile views.

```text
React clients -> local/hosted identity adapter -> active profile + session + quota
            \-> Workstation UI state -> Notes + Listening Scores + playback runtime
            \-> repository/capability interfaces -> domain + schemas -> sidecars
                                              \-> Fastify hosted workflow
                                                  \-> PostgreSQL + PostGIS + RLS
                                                  \-> filesystem/S3 object adapter
                                                  \-> database-backed FFmpeg worker jobs
                                              \-> browser metadata adapter
                                              \-> Tauri commands -> desktop-native Rust
                                                                 \-> SQLite + local library
                                                                 \-> ffprobe/MediaInfo/FFmpeg

Workstation UI state -> versioned browser/WebView storage
```

React components do not contain SQL, filesystem, subprocess, or HTTP logic. They receive an
`ItemRepository` and a `LocalLibraryController`, then use domain methods for mutation. The native
Item repository validates every sidecar through the shared TypeScript serializer while the Rust
library enforces revision, path, checksum, atomic-write, and normalized-database guards.

The archive application in `packages/ui/src/app` is a route shell over one controller. State and
actions are grouped into hooks (navigation, local archive persistence, Items, bundles, capture,
Library, Projects, workstation), the open archive is provided through a context, and each view
has a small container that reads it and renders the lazily loaded view.

Draft capture deliberately accepts incomplete metadata. Submission and publication transitions
resolve the active Project Template and enforce their different field, vocabulary, geometry,
rights, and consent requirements at that boundary.

The API route layer does not write tables directly. `@cesta/server` performs authentication,
permission checks, state transitions, public projection, upload verification, and audit creation;
the PostgreSQL adapter repeats tenant and sensitive-data boundaries through RLS. Exact geometry and
original object references are not columns on publicly readable rows. Rust remains limited to the
desktop native boundary and does not fork the shared domain.

Portable bundle and public projection details are in
[`portable-exports.md`](./portable-exports.md).
Research exchange and extension boundaries are in
[`research-integrations.md`](./research-integrations.md).
Listening Score, Showcase, archive, Study, and local-state boundaries are in
[`listening-workstation.md`](./listening-workstation.md).
Local profile, attribution, quota, and D1/R2 or Supabase migration boundaries are in
[`local-identity.md`](./local-identity.md).
