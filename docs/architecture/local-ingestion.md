# Local ingestion vertical slice

Milestone 2 preserves an audio original and its evidence inside a user-selected Cesta Library. The
React interface sees only typed repository and local-library capabilities. Tauri commands select
paths and stream progress; `crates/desktop-native` owns SQLite, filesystem, hashing, inspection,
and derivative generation.

## Portable layout

```text
Cesta Library/
├── cesta.sqlite
├── library.json
├── objects/sha256/aa/bb/<complete-sha256>.<ext>
├── sidecars/items/<uuid>.json
├── sidecars/local-archive.json     # archive mirror after save
├── derivatives/<asset-uuid>/
│   ├── preview.m4a
│   ├── peaks.json
│   ├── waveform.png
│   ├── spectrogram.png
│   ├── analysis.json
│   ├── ffprobe.json
│   └── mediainfo.json
├── jobs/
├── logs/
└── backups/
```

`library.json` supplies a stable library ID and format version. Sidecars are canonical portable
aggregates. SQLite stores the same Item and ingestion subset in normalized rows for revision
checks, local queries, job state and recovery. SQLite also stores the revisioned local
archive document. Preserve the [entire closed folder](local-backup-restore.md#desktop).

## Ingestion sequence

1. Validate the selected source path, extension, and required stable IDs. Folder selection walks
   recursively without following symlinks, stops at a bounded depth, and returns at most 500
   supported audio candidates in stable path order.
2. Create and persist a job before copying.
3. Stream source bytes to a job partial while calculating SHA-256.
4. Move the verified partial into its content-addressed path, make it read-only, and re-hash both
   source and preserved copy.
5. Run ffprobe JSON extraction. Run MediaInfo JSON extraction independently; retain a structured
   unavailable/error report if it cannot run.
6. Normalize only supported technical and BWF fields while embedding the complete raw reports in
   the Audio Asset and writing report artifacts.
7. Generate an AAC listening preview, waveform peaks at 256/1024/4096 bins, waveform image,
   spectrogram, and technical analysis with FFmpeg.
8. Atomically save the sidecar, persist normalized records and derivatives, complete the job, and
   expose derivatives and preserved objects through Tauri's scoped asset protocol (see the threat
   model for the scope and the per-record identity check).

Every stage updates SQLite and emits a typed progress event. A failure keeps the immutable copy if
it was already verified, marks the job failed with a code and message, and never mutates the source.

The batch coordinator applies one Project and optional Activity/walk to every selected candidate,
while retaining a per-file title override. Each candidate runs as its own durable ingestion job so
one extractor failure does not discard successful neighbors. Activity tags, municipality, place,
time, visibility, and rights defaults are inherited with activity provenance after ingestion;
explicit Item edits remain distinct user provenance.

## Metadata and provenance

Technical values belong to the Audio Asset and name their extractor. Full raw reports are retained
even when selected fields are normalized. A BWF origination date without a time zone remains an
unconfirmed local time and does not gain invented UTC. The editor displays this boundary and uses a
domain operation to record reviewed capture time, recordist, equipment, and field context as
human-entered provenance.

Technical analysis and warnings are stored separately from Listening Records. Cesta does not turn
measurements into listening interpretation.

## Recovery and tests

The Rust integration test imports the committed BWF fixture, checks its source and preserved
checksum, verifies a read-only content-addressed original, probes the generated preview, checks all
required derivatives, and reopens the same library to recover an identical sidecar from SQLite. A
separate failure test confirms that a missing required ffprobe executable persists a failed job
without losing the already verified original. MediaInfo's successful mapping path is tested with a
controlled executable because the developer machine need not have MediaInfo installed.

Migration 4 persists the original ingestion request and an optional retry parent on every job. The
Inbox lists failed jobs, and retry creates a new attempt from that retained request. The integration
test forces an extractor failure, reopens the job record, retries with the available toolchain, and
confirms that the original remains deduplicated by checksum.

## Non-destructive edit rendering

Milestone 8 stores an edit recipe independently of its render. The editor selects a region from the
existing waveform envelope and records ordered trim, fade, gain, channel/downmix, and optional
normalization operations. Saving another decision creates a linked recipe version; it does not
rewrite the earlier version.

The native renderer resolves only the managed source Asset, verifies its recorded SHA-256 before
processing, and passes an argument array directly to FFmpeg. Operations become filters in recipe
order; a mono or stereo output policy joins the chain before normalization, so the level is measured
on the signal that is written. Peak normalization measures the sample peak (`volumedetect`);
loudness normalization uses FFmpeg's measured two-pass `loudnorm` flow. Because `loudnorm` resamples
to 192 kHz internally, the `preserve` sample-rate policy writes the source rate explicitly. It writes to a job
temporary, probes and hashes the result, verifies the source again, then atomically places the new
file under the derivative directory. Sidecar and SQLite persistence occur before success is
reported, and a persistence failure removes only that new derivative.

The resulting `edited_derivative` has a new stable ID and checksum and records its source Asset,
recipe, technical metadata, and renderer versions. The integration test renders the committed BWF
fixture, confirms the original hash did not change, checks duration and channel output, and reopens
SQLite to recover the same lineage.
