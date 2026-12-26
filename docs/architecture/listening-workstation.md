# Digital Listening Workstation

Cesta's workstation treats composition as a relation among sound, place, memory, and attention.
It does not reduce that relation to an audio arrangement. A Listening Score gives typed, shared
time to three different materials—text, attributed listening, and sound—and lets intentional
silence remain part of the score.

This document describes the implemented surface and its present data boundary. It is not a
claim that the deferred hosted, agentic, branching, or collaboration systems already exist.

## Product surfaces

The primary navigation groups the new work around the existing archive:

- **Home** introduces the Digital Listening Workstation and reports live counts for its main work
  areas.
- **Composer** authors and previews Listening Scores.
- **Sounds** contains every Item with at least one Audio Asset, including mixed Items that also have
  Listening Records. Project, tag, capture/creation/update date, and date-range filters operate on
  the current local archive.
- **Listening Records** presents the current head of each revision chain. Human and machine
  authorship remain separate; exact `human`, `collective`, `agent`, and `hybrid` actor kinds remain
  available as a second filter. Project, tag, listening/creation date, and date-range filters do not
  erase attribution or execution provenance.
- **Notes** is the shared text archive used by Composer.
- **Study** searches the selected local archive and deliberately separates measurable technical
  metadata from interpretive Listening Records. Sonic Field, Lexicon, Vault, and Library appear as
  named research directions with an explicit unconfigured state; Study does not make network
  requests to them.
- **Settings** distinguishes the browser, desktop design preview and installed desktop
  application. It reports versions, archive counts, storage and recovery controls. An optional
  Shared Pool sign-in connects to a hosted Project while leaving the selected archive local.

Library, Map, Timeline, Activities, Projects, and Inbox remain available as contextual archive and
workflow surfaces. The new archives are focused views over the same Items rather than replacement
databases.

## Listening Score model

`@cesta/domain` defines `ListeningScore`, `WorkstationNote`, and the typed track and cue contracts.
The Composer guarantees at least one lane for each semantic kind and preserves additional tracks,
including multiple independently mixed Sound tracks:

| Lane      | Cue reference                                        | Temporal meaning                                                |
| --------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| Text      | `WorkstationNote.id`                                 | Show the shared Note while its cue is active.                   |
| Listening | `ListeningRecord.id`                                 | Present an existing attributed account while its cue is active. |
| Sound     | `AudioAsset.id` plus source range and optional fades | Play the referenced source during the cue interval.             |

Cues carry an order, start, and positive duration. Domain validation also checks score and track
identity, kind compatibility, timing within the score, Sound source-range consistency, fade bounds,
stable ordering, mixer ranges, automation parents, point ordering, unique times, and parameter
bounds. Sound cues reference preserved assets; arranging, trimming, fading, muting, panning,
automating, or mixing them in a score does not alter an original Audio Asset.

Each Sound track stores a reproducible channel mixer with volume trim, stereo pan, mute, and solo,
plus linear volume and pan automation lanes. Volume automation is an offset in decibels from the
channel trim; pan automation offsets the static pan and is clamped to the stereo field. Cue-level
trim, normalization preview, and display color remain in the playback runtime sidecar for backward
compatibility and do not alter an original.

### Coded and natural silence

`CodedSilence` is an ordered timed interval attached directly to a Listening Score, not a fourth
media lane. It names absence as a compositional decision. During an active coded-silence interval,
Showcase identifies coded silence and suppresses overlapping Sound cues. Active Text and Listening
cues may still be presented because silence describes the acoustic state, not an empty interface.

Every output sample at or after the start and strictly before the end of coded silence is zero
on every channel. Overlapping and touching intervals act as one. A half-cosine transition of up
to 3 ms uses only surrounding material, clipped at the score edges. In a gap shorter than two
transitions, the nearer silent edge determines each sample’s gain. Preview, seeks and loops use
the same rendered mix. The source Assets and cue timings stay unchanged.

Natural silence is any interval in which no audible Sound cue is active after mute and solo state
is applied. The playhead advances through both natural and coded silence. Cesta does not close,
skip, or time-compress either kind of interval.

## Composer and Showcase

Composer has three connected regions:

1. A score index creates, selects, titles, assigns, exports, and removes Listening Scores.
2. An archive rail searches Sounds, current Listening Records, or Notes. Listening results can be
   reduced to human or agentic authorship. Selecting a result creates a typed reference cue; it does
   not duplicate the source record.
3. A continuous multitrack timeline places and edits cues and coded silence. Cue start and duration
   can be dragged or entered numerically. Sound cues additionally retain their source start and
   fades. Sound channel strips expose mute, solo, volume, pan, and metering; two automation lanes per
   Sound track accept points at the playhead and support pointer or keyboard editing.

The Notes tab can create a Note and add it to the Text lane in one action. The new Note enters the
same app-owned collection displayed on the Notes page. Editing it there updates the material read
by its Text cues. Deleting it removes Text cues that point to it instead of leaving a knowingly
dangling reference.

Showcase uses the same playhead and score. At each moment it:

- renders every active Note as text;
- renders every active Listening Record as a separately attributable account;
- plays every audible active Sound cue together unless coded silence overrides it; and
- evaluates each Sound track's volume and pan automation through a Web Audio stereo graph when the
  browser supports it, with a safe mono volume fallback;
- identifies the acoustic state as sound active, coded silence, or natural silence.

This is browser playback over resolved media references. It is not a multitrack render and does not
write a new audio derivative.

## State and export boundary

Workstation Notes, Listening Scores, and score runtime state remain one validated v0.3 envelope,
shared by Composer and Notes. Cesta stores that envelope inside a revisioned
`cesta-local-archive@1` document with Projects, templates, Activities, and optional attribution.
The browser and desktop preview commit to IndexedDB. The installed app commits to SQLite
and mirrors the document at `sidecars/local-archive.json` inside the selected Library. Browser tabs receive invalidations and
compare revisions before saving. Stale Note, Item, and template forms retain their drafts for
review instead of silently rebasing them over newer data.

If another tab changes or removes an open Item, its editor keeps the draft in memory and
blocks saving and deletion. **Download private draft** saves the current fields as JSON for
manual recovery, including incomplete text and any open Listening draft. The download can contain
private locations. It excludes media bytes and cannot be imported as a sidecar. Download it
before leaving the editor or loading the saved version.

When a Note revision conflicts, Notes keeps the draft separately in local browser or WebView
storage for this Library and tab. Returning to Notes reopens it for review. Drafts from closed
tabs can be downloaded from the Notes list. Downloading leaves the recovery copy in place until
you load the saved Note or explicitly discard the copy. These copies are outside archive exports.

On first open, the loader can import `cesta.ui.workstation.state.v0.3`, the preceding v0.2 envelope,
the older split Notes/Composer keys, and `cesta.ui.attribution.v0.1`. The legacy keys are retained.
The first native Library imports legacy browser state once; later Libraries are independently
scoped. A pending copy can recover an unfinished write. Settings offers inspection and replay
when the revision still matches. This state
is not stored in canonical Item sidecars, PostgreSQL, or a hosted repository, and does not sync
between devices.

`Export score` produces `cesta-listening-score@1.0` JSON with the score, its playback policy,
playback-only runtime state, and referenced Notes, Listening Records, and Audio Assets. The package
states that originals are reference-only and unchanged. It is not a rendered audio file, a
canonical Cesta Item sidecar, a self-contained media bundle, or proof that another installation can
resolve the referenced assets. There is no standalone import of the reference JSON.

**Private score ZIP** creates a scoped `cesta-browser-backup@1` for **Restore browser backup**
in a clean profile. It contains the selected score and its runtime state, referenced Notes,
full referenced Items and their history, managed files, attribution and Project context.
Private locations and unrelated records within those Items may travel too. A missing source,
a checksum mismatch or a blocking rights setting stops packaging. The ZIP is unencrypted.
Keep a separate [full backup](local-backup-restore.md) for other work and preferences.

## Relation to research integrations

The Listening archive and Composer consume Listening Records already present on Items. Those
records may have human, collective, agent, or hybrid actors and may have arrived through Cesta's
provenance-preserving Acousmata adapter. The workstation does not invoke Acousmata, run an agent,
or manufacture an interpretation merely because an agent-authored record is visible.

The deny-by-default policy in
[`research-integrations.md`](./research-integrations.md) still governs external machine processing.
Filtering, reading, and arranging a record are not permission to process original audio or create a
new machine account.

## Explicitly deferred

The following are future layers, not partial claims:

- branching, conditional cues and interactive paths,
- agent execution, agent-assisted Study and automatic Listening Record generation,
- live Sonic Field, Lexicon, Vault, Library or other research connectors,
- collaborative editing, semantic conflict merges and automatic synchronization of scores,
- hosted score persistence and merging a score into an existing Library,
- rendered multichannel or stereo score outputs.

These additions should preserve the current distinctions: sources and interpretations are not
equivalent, machine and human accounts remain attributable, and silence is part of continuous time
rather than missing data.
