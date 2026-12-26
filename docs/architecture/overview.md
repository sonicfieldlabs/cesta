# Architecture overview

Cesta uses one TypeScript domain and sidecar contract across local and hosted distributions. The
Tauri desktop client adds a narrow Rust adapter for durable local files, SQLite, hashes, and media
tools. The hosted profile adds a Fastify boundary over the same domain and serializer, with
PostgreSQL/PostGIS, a private object store, and a database-backed worker queue.

[Storage and transfer boundaries](capabilities.md) distinguish the web application from the
desktop design preview, the installed desktop application, Shared Pool and the public catalog.

Cesta keeps batch behavior above those adapters. The shared client helper orders a recorder
folder and isolates per-file failures; domain operations apply Activity inheritance, explicit bulk
exceptions, provenance, and Project Template readiness. Local retry reconstructs a native attempt
from its persisted request, while hosted bulk updates and retries remain transactional and
role-constrained in PostgreSQL.

The desktop import drawer applies Activity restrictions to a fresh draft. New file and folder
imports and their retries keep publication, downloads and machine processing off. Review
permissions and consent in the Item editor. Inbox flags earlier Activity imports with a positive
grant and no attributable approval for that field. Existing records stay unchanged during review.

Cesta provides two outward-facing paths without weakening the archive boundary. Private Project
bundles preserve the full graph and can include verified managed bytes; public datasets are built
from a smaller projection that cannot represent originals, exact-only geometry, private listening
records, or internal rights notes. The public map is loaded as a separate browser chunk and renders
only that publication projection.

Cesta keeps edits inside the same provenance graph. Ordered, versioned recipes refer to an
immutable source Asset; every render creates a separately hashed `edited_derivative` that refers
back to both the source and recipe. The waveform editor is lazy-loaded and uses precomputed peaks,
so opening an Item does not decode its complete original. The browser renders a 24-bit PCM WAV from locally decodable sources.
The desktop design preview simulates native rendering. Tauri uses the native FFmpeg path and
the hosted API queues recipes for a restricted FFmpeg worker.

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

Local use requires no account. Optional attribution supplies ownership and actor IDs. Existing
authors retain their identities. Device storage limits apply independently of attribution.
Hosted users authenticate separately. A Pool session allows explicit metadata exchange with
a mapped Project and does not replace the local repositories.

```text
Archive UI
  ItemRepository + LocalArchiveStateRepository
    web and desktop preview -> separate IndexedDB archives + managed media
    installed Tauri -> Rust -> SQLite + Library files + FFmpeg tools
  local preferences and recovery -> browser or WebView storage
  explicit Shared Pool client -> authenticated HTTP API
Public catalog -> reduced anonymous HTTP API
Hosted workflow -> PostgreSQL/PostGIS + private filesystem + worker queue
```

The local archive document holds Projects, templates, Activities, attribution and the
workstation envelope. On desktop, SQLite is authoritative and the JSON mirror is repairable.
Item sidecars pass through the TypeScript serializer. Native code checks revisions, paths
and hashes. Browser media and archive metadata use separate stores. Staging and recovery
are necessary when one operation spans both stores.

The archive application in `packages/ui/src/app` is a route shell over one controller. State and
actions are grouped into hooks (navigation, local archive persistence, Items, bundles, capture,
Library, Projects, workstation), the open archive is provided through a context, and each view
has a small container that reads it and renders the lazily loaded view.

Draft capture deliberately accepts incomplete metadata. Submission and publication transitions
resolve the active Project Template and enforce their different field, vocabulary, geometry,
rights, and consent requirements at that boundary.

The hosted workflow in `@cesta/server` performs authentication,
permission checks, state transitions, public projection, upload verification, and audit creation.
The PostgreSQL adapter repeats tenant and sensitive-data boundaries through RLS. Exact geometry and
original object references are not columns on publicly readable rows. Rust remains limited to the
desktop native boundary and does not fork the shared domain.

Portable bundle and public projection details are in
[`portable-exports.md`](./portable-exports.md).
Research exchange and extension boundaries are in
[`research-integrations.md`](./research-integrations.md).
Listening Score, Showcase, archive, Study, and local-state boundaries are in
[`listening-workstation.md`](./listening-workstation.md).
Local attribution and migration from earlier identity records are described in
[`local-identity.md`](./local-identity.md).
