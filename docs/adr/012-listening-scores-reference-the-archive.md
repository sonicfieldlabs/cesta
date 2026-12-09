# ADR-012: Listening Scores reference the archive in continuous time

## Status

Accepted.

## Context

Cesta needs to compose listening situations without treating every material as audio or collapsing
notes, attributed Listening Records, and preserved Audio Assets into one generic clip. It also
needs to distinguish an intentionally authored silence from an ordinary interval in which no sound
is active.

## Decision

A `ListeningScore` has three semantic track kinds—Text, Listening, and Sound—and may preserve more
than one track of a kind. Every cue is a timed reference to a record owned elsewhere: a Workstation
Note, a Listening Record, or an Audio Asset. Sound cues add a source range and optional fades but
never alter the referenced original. Sound tracks carry portable mixer values and linear volume/pan
automation so the score can reproduce its channel relationships. Cue trim, normalization preview,
and display state remain outside the archival score contract.

`CodedSilence` is a named timed interval on the score rather than a fourth track. It overrides
overlapping Sound playback while active. Natural silence is derived whenever no audible Sound cue
is active. The shared playhead advances continuously through both forms of silence while active
Text and Listening cues may remain visible.

Workstation Notes are shared between Composer and the Notes page. Listening cues can use existing
human, collective, agent, or hybrid Listening Records, but arranging a machine-authored record does
not authorize or execute machine processing.

The v0.1 UI persists scores, Notes, and playback runtime through versioned browser storage and can
export a reference-oriented score JSON. This storage and export are not promoted to canonical Item
sidecars, native SQLite, PostgreSQL, synchronization, packaged media, or rendered audio.

## Consequences

- Text, interpretation, sound, and silence can coincide without being treated as equivalent data.
- Composer and Notes share records instead of maintaining divergent copies.
- Archive originals and Listening Record provenance survive composition unchanged.
- Showcase can state whether the current acoustic condition is sound, coded silence, or natural
  silence without skipping time.
- A score may contain unresolved references after transfer unless a later importer or bundle
  verifies and supplies its dependencies.
- Branching, agent execution, collaboration, canonical repository persistence, score import, and
  audio rendering require later decisions and implementation.
