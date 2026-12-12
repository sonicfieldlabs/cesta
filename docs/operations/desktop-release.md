# Desktop release

`.github/workflows/release-desktop.yml` builds the macOS app, signs the update, and publishes a
GitHub Release when a `v*` tag is pushed. A dispatched run is a dry run: it builds and uploads the
workflow artifact but never creates a Release.

## What a release run checks

1. **Version agreement.** `node .github/scripts/release.mjs versions vX.Y.Z` compares the tag with
   every `package.json` (root, `apps/*`, `packages/*`), `apps/desktop/src-tauri/tauri.conf.json`
   and both `Cargo.toml` files. Any difference fails the run. Check the current tree with
   `node .github/scripts/release.mjs versions`. For an approved release, choose a new unused
   version, update all sources and lockfiles together and re-run all checks. Never reuse a tag.
2. **Release notes.** The run fails when `CHANGELOG.md` has no `## X.Y.Z` section. That section is
   the Release body and the `notes` field of `latest.json`, which the in-app update prompt shows.
3. **CI on the exact commit.** The run fails unless `ci.yml` has a successful run for the tagged
   commit. Require the full run with `pnpm check`, PostgreSQL, browser and sharing results.
4. **Signing key present.** The run fails before building if `TAURI_SIGNING_PRIVATE_KEY` is empty.
5. **Complete artifacts.** The run fails unless there is exactly one `.dmg`, exactly one
   `.app.tar.gz`, its `.sig` signature, and a written `latest.json`. A Release without a signature
   or `latest.json` would leave every installed copy with no update path.

The concurrency group never cancels a running release. Actions are pinned by commit SHA. The Rust
toolchain is pinned in `rust-toolchain.toml` (also passed to the toolchain action) so that a new
stable lint cannot turn the gates red without a code change.

## Updater signing key

The updater verifies each update against the public key in `tauri.conf.json`
(`plugins.updater.pubkey`). Use repository secrets
`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` for the matching private
key and password. The workflow explicitly checks for a key. An encrypted key also needs its
correct password to sign.

Keep the original signing identity and its recovery copy secure. A key change can make updates
unverifiable for existing installations. If the key is unavailable, stop distribution and plan
a trusted recovery or reinstall. Never commit a private key or change the embedded public key
as a workaround for a failed release check.

## macOS signing and architectures

- **Decision (December 2026): ad-hoc signing.** `bundle.macOS.signingIdentity` is `"-"`: no
  Developer ID and no notarisation. Gatekeeper blocks the first launch of a downloaded copy until
  the user allows it: Control-click the app, choose Open, and confirm (or use System Settings →
  Privacy & Security → Open Anyway). The Release notes say so. Updates installed through the
  in-app prompt are verified by the updater signature above.
- Developer ID signing and notarisation would remove that first-launch step; they need a paid
  Apple Developer account and its certificates as repository secrets.
- The release runner is Apple silicon, so builds are **arm64 only** (`darwin-aarch64` in
  `latest.json`). There is no Intel or universal build.

## Update prompt in the app

Settings → Operational overview → Desktop updates shows the version and update source.
Cesta also checks quietly at startup. A late result cannot replace an active manual check
or installation. Review the notes, finish saves and make a closed Library backup before
choosing **Install and restart**. An unreachable service leaves the installed application usable.

## Recovery rehearsal

Use a disposable copy of a [closed Library](../architecture/local-backup-restore.md#desktop)
and the last qualified installer. Import a fixture, verify the original and sidecars, then
reopen a separately restored copy. Confirm a failed signature or interrupted download leaves
the current installation usable. With an authorized signed candidate, install and restart,
verify the application version and compare Library identity, records, attachments and hashes.
For rollback quit Cesta, restore the previous trusted package and open a separate copy of
the matching **pre-upgrade** Library. Preserve the failed copy and newer work for review.
An unsigned harness or design preview cannot verify the signed update path.
