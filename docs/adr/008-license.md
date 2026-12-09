# ADR-008: AGPL-3.0-or-later application license

- Status: Accepted for prototype; institutional review required before public release
- Date: 2026-08-09

## Context

Cesta is intended as public infrastructure, including hosted institutional deployments. The
plan recommends protecting improvements made to network-hosted versions.

## Decision

Application and server code use `AGPL-3.0-or-later`. Documentation is intended for CC BY 4.0,
and every fixture records its own compatible terms.

## Consequences

Dependencies, FFmpeg build options, fonts, icons, MediaInfo distribution, and partner policies
must be reviewed before a public release. MPL-2.0 may later be evaluated for selected libraries
only through a superseding decision.
