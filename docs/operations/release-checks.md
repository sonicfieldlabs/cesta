# Release checks

Compare the [English and Spanish capability guide](../architecture/capabilities.md) with the
candidate build. Use synthetic data until the deployed client and server pass the privacy checks.
Apply migrations through 0014 with the matching server and run the
[hosted qualification checks](hosted-qualification.md). Migration 0012 keeps existing publications
and publications under an earlier template out of anonymous reads until withdrawn to draft, reviewed and
published again. Never reset approval flags in bulk. Previously downloaded copies remain.
Older clients cannot enforce device-side field filtering. Update every participant before
sharing. A private local edit leaves the previous server copy intact until explicit withdrawal.
The private map preview can show unpublished locations. Public GeoJSON exports only eligible
published Items. Keep exact GeoJSON, Item sidecars and Project ZIPs private.
Use synthetic data for demonstrations. Continue local editing with an independent copy of
source media. Verify a [closed Library backup and restore](../architecture/local-backup-restore.md)
before resetting storage, cleaning up files or applying migrations.

## Run locally

Use the pinned pnpm and Rust toolchains, Node 22.12 or newer, FFmpeg and ffprobe.
Install the browser once with `pnpm exec playwright install chromium --only-shell`.
For an existing Chrome installation, set `CESTA_BROWSER_CHANNEL=chrome` instead.

Before running the checks, set `CESTA_TEST_POSTGRES_URL` to an isolated, disposable test
database with PostGIS available and `CESTA_REQUIRE_POSTGRES_TESTS=1`. The database tests create
and migrate objects. Never use a deployment or a Library with participant data.
Run each command separately from the repository root. Record every exit status.

```sh
pnpm install --frozen-lockfile
node --test .github/tests/*.test.mjs
pnpm check
pnpm test:release
```

The project check builds the packages, the web application and the desktop design preview. The browser and
sharing tests use that output. After changing source, rebuild before running them. If the
native tests fail after the build finishes, still collect the independent browser and sharing
results. A missing build, unavailable browser or setup error is an incomplete run.

To isolate one group after a successful build, use its command below.

```sh
node --test scripts/qualification/sharing.mjs
node --test apps/web/qualification/browser.mjs
cargo test --locked --manifest-path crates/desktop-native/Cargo.toml --test ingestion attach_ingested_audio_to_an_existing_item -- --exact
```

## What a result covers

| Check             | Expected behavior                                                                                                                                           | Environment                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Private creation  | Listening, recording and combined creation retain explicit privacy. Listening prose stays separate from the Item summary, including after a Project change. | Production build, Chromium and IndexedDB                |
| Pool edits        | Eligible edits sync. Private changes, precise coordinates and newly entered hidden notes stay local when sharing is off.                                    | Synthetic records and a capturing transport             |
| Public withdrawal | A coordinator can withdraw consent and subsequent public reads return unavailable.                                                                          | Hosted workflow with in-memory stores                   |
| Native attachment | Audio and capture attach to the intended Item, with one preserved original and a valid hash on reopen.                                                      | Temporary SQLite Library and the repository BWF fixture |
| Storage refusal   | Failure to store media leaves no empty recording after reload.                                                                                              | Injected browser quota error                            |
| Sidecar import    | Reject foreign workspaces, missing Projects and mismatched Activities. Verify saved Items, media and workstation ZIP hashes before and after reopening.     | Chromium with IndexedDB                                 |
| Item drafts       | A second writer cannot delete a newer Item. Remote deletion leaves an open draft available for private download.                                            | Separate Chromium tabs                                  |
| Score sources     | A linked Listening Record remains available to Composer and verified backup.                                                                                | Production build and a new score                        |
| Study recovery    | Quarantine keeps the original text through reload and verified backup. Undo restores the exact original even for unsupported numbers.                       | Malformed local exercise data                           |
| Note deletion     | A saved deletion releases its unreferenced browser file.                                                                                                    | Chromium with IndexedDB                                 |
| Browser restore   | The downloaded backup restores the Item, Note, audio and attachment digests after a cold reload.                                                            | Separate Chromium profiles                              |
| Reset             | A refused file deletion leaves a resumable operation after reload.                                                                                          | Injected IndexedDB failure                              |
| Pending saves     | A fresh tab can export and replay a failed save at the matching revision.                                                                                   | Separate tabs with a failed state write                 |
| Navigation        | Canceling navigation from the player preserves the unsaved title.                                                                                           | Browser editor and MiniPlayer                           |
| Recovery          | A second tab cannot claim a recording or paused take. Closing the first tab permits recovery and another tab cannot claim the recovered review.             | Generated tone with three tabs                          |
| Playback          | A cold queue retains three uploads. Playback transfers between the bar and an inline player.                                                                | Chromium with IndexedDB                                 |
| Composer          | Check source offset, solo, pan, a curved fade and coded silence against exact sample indices.                                                               | Chromium OfflineAudioContext at 48 kHz                  |
| Mobile header     | Play, copy and export have independent clickable targets.                                                                                                   | 390 CSS pixel Chromium viewport                         |

Check a consenting public Item and attachment, then withdraw consent or change the
template and verify anonymous Item, file, Project and list reads again.

The browser tests use a loopback server, fresh contexts and a generated audio signal.
The server tests use no live Pool. Never provide participant data or real Library paths to
these checks. A failed assertion blocks release. Do not convert it to a skip or an expected
failure. Preserve the intended outcome if the implementation changes.

## Recording and playback qualification

Use a dedicated test profile. Live WAV takes use an exclusive Web Lock where available.
The IndexedDB fallback renews every ten seconds and allows takeover after 30 seconds
without renewal. A previous writer loses write access on takeover. Test background
suspension on the target browser. Close older clients before recording. Older clients
do not enforce these checks. Local recovery holds private audio, markers, coordinates
and notes. Save and verify the Item before clearing browser storage.

- WAV uses 16-bit interleaved PCM. A take stops at 96 MiB or the estimated space for
  two copies after reserving 8 MiB, whichever is smaller. The estimate uses the actual
  sample rate and channel count. Save the take and start another for longer sessions.
  Compressed takes use memory and lack crash recovery. The New Item shortcut uses
  compressed capture. Check permission denial, revocation, input loss and retry.
- Check the first and last frames, mono and stereo, marker offsets and stored hashes
  after interruption. Repeat near the limit and under storage pressure. Record peak
  memory on each supported phone and desktop. Include sleep, headphones and calls.
- Before recording, monitor a steady reference for three seconds. The input accepts
  1–160 dB SPL. Check empty, invalid, silent and unstable inputs, a changed microphone
  or input gain, cancellation and restart. A failed window must preserve the previous
  offset. Check the approximate reading against an independent instrument. Some
  hardware gain changes are invisible to the browser and require manual recalibration.
- Recorder and Study start new Items and Listening Records as Private. Verify the
  separate choices after recovery, on Project or Activity changes, and after attaching
  a response to an existing Item. Check that the target keeps its own audience.
  During GPS acquisition, wait for a fix or choose **Save without location**. Check
  the displayed fix time and accuracy, denied retries, removal and late callbacks.
- Composer renders an in-memory stereo mix at the playback context’s sample rate.
  Check both channels at 44.1, 48 and 96 kHz. Every sample in a coded silence must be
  zero from its inclusive start to its exclusive end, including short, overlapping
  and adjacent ranges. Check transitions outside that interval separately by ear.
  The 48 kHz browser regression fixture requires exact sample boundaries for its
  millisecond events and absolute amplitude error below 0.001. Gain and pan envelopes
  use intervals of at most 2 ms. Playback starts with 25 ms scheduling lead rounded
  up to the next frame. Hiding the tab or suspending the audio context pauses playback.
  Measure the signal separately from device output latency. Check repeated seeks,
  loop boundaries, edits, deliberate stalls and focus changes.
- Composer and local editing apply a 256 MiB estimated working-set limit per operation.
  This does not measure browser or decoder overhead. Compare an exported WAV with a
  known reference clip and verify the original hash. The browser ceiling uses sample
  peaks. Check desktop codecs and loudness separately with the packaged FFmpeg.
- JSON score export contains references and private metadata. Inspect the missing or
  changed source list. The private score ZIP contains the complete referenced Items,
  including private history and locations, referenced Notes and their files, attribution,
  Project context, score and runtime. It is unencrypted. Verify on a fresh browser
  profile via Settings and Restore browser backup. Compare order, references and hashes.
  Keep a separate full Library backup. A score package does not preserve unrelated work.

## Verify the user instructions

The backup and restore tests in `pnpm test:release` open fresh profiles, exercise Settings in English and Spanish,
create a private Project, inspect both Project ZIP variants and check the stored file inventory.
They restore a browser backup with the network disabled, reopen a Note and play the recording.
A separate check distinguishes the desktop preview database and its simulated operations.
For disposable examples, set `CESTA_SAMPLE_DIR` to an existing empty private directory outside
the checkout. The tests write only synthetic browser backups, Project ZIPs and file checklists.
A second run needs a new directory. Do not use a directory that holds real exports.

## Evidence and release decision

CI and the hosted workflow require separate explicit dispatches. Before distribution, require
the full CI run on the exact release commit, check the revision of each result and retain the
logs. The local version check is `node .github/scripts/release.mjs versions`. A tagged desktop
release also requires a new matching version, its own CHANGELOG section, updater signing and a
staged recovery test. See [desktop release](desktop-release.md).

Record the revision and working-tree state, runtime versions, test names, observed failures,
skipped prerequisites, responsible reviewer and supporting logs outside the source tree.
Evaluate each profile independently. Hold any route with an unresolved critical or high-impact
failure. For deferred checks, name the owner and the exact runtime or device still excluded.
A synthetic test cannot qualify a physical device or another deployment. Keep the last
verified archive copy and compatible application available for rollback.

## Profile a local production build

Run the following from the workspace root after building and installing the qualification browser.

```sh
CESTA_ROUTES=1 CESTA_STARTUP=1 node apps/web/qualification/performance.mjs
```

The script uses disposable Chromium profiles, a loopback Vite preview and synthetic
metadata from the test fixtures. Expect substantial memory use during the 50,000 Item run.
It never opens the installed desktop Library. Save the JSON lines with the tested revision,
hardware and browser version. The default is 30 samples per archive size. For a short smoke
test set `CESTA_COUNTS=1000 CESTA_REPEATS=3`. Set `CESTA_COUNTS=0` to run only selected
route and startup checks.

- Route checks measure transferred and decoded JavaScript, including a separate public
  error route. Limits apply to decoded bytes. Map worker bytes may be absent from
  main-thread coverage. The offline shell budget is 2.1 MB before compression.
- Startup checks time cold, warm and offline loads of the seeded Library. Scale tests
  block service workers and measure IndexedDB read time, reload through a visible row,
  retained JavaScript heap after collection, search and metadata save. A pair of
  animation frames approximates paint. Reload includes the test runner's wait for a row.
- Inspect the first search separately from the distribution. The first nonempty query
  builds the index. Check the 10,000 Item search p95 against 150 ms on a comparable device.
  A separate release test checks active blob URLs after 20 Library round trips.
