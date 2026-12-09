# ADR-010: Audio edits are versioned recipes

## Status

Accepted.

## Context

Cesta must support practical listening and publication edits without weakening the archival
identity of an original recording. A rendered file alone cannot explain which source was used,
which operations were requested, or whether a later adjustment replaced an earlier decision.
Desktop and hosted distributions also need the same portable description while using different
execution boundaries.

## Decision

An audio edit is an immutable, versioned `EditRecipe` attached to one source Audio Asset. Each
version records its predecessor, ordered operations, output format, author, and creation time. The
supported operation set is trim, fade in/out, gain, channel selection, mono downmix, peak
normalization, and loudness normalization. A normalization operation, when present, is last.

Rendering always creates a new `edited_derivative` Audio Asset. It never writes to the source. The
derivative records both `sourceAssetId` and `editRecipeId`, its own checksum and technical metadata,
and renderer/tool versions. The renderer verifies the source checksum before and after FFmpeg runs.
Loudness normalization uses FFmpeg's measured two-pass workflow; missing or invalid evidence is a
failure, not a neutral value.

The React editor depends on the local-library render capability. Tauri invokes the native Rust
renderer; hosted requests enqueue a restricted worker job over private object storage. The browser
fixture adapter may simulate completion for interface tests but must identify itself as a preview
and cannot claim binary rendering.

## Consequences

- Originals retain stable archival identity and checksum.
- Recipe history can be compared without merging or overwriting decisions.
- Rendered outputs remain reproducible to the degree permitted by recorded inputs and tool
  versions.
- Exported sidecars carry both recipe history and derivative attribution.
- Cancellation and hostile-media resource limits remain separate operational hardening work.
