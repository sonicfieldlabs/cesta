# Desktop release

`.github/workflows/release-desktop.yml` builds the macOS app, signs the update, and publishes a
GitHub Release when a `v*` tag is pushed. A dispatched run is a dry run: it builds and uploads the
workflow artifact but never creates a Release.

## What a release run checks

1. **Version agreement.** `node .github/scripts/release.mjs versions vX.Y.Z` compares the tag with
   every `package.json` (root, `apps/*`, `packages/*`), `apps/desktop/src-tauri/tauri.conf.json`
   and both `Cargo.toml` files. Any difference fails the run. Today the library packages and
   `crates/desktop-native` are at 0.1.0 while the apps are at 0.1.1, so the check fails until the
   next release bumps them all together.
2. **Release notes.** The run fails when `CHANGELOG.md` has no `## X.Y.Z` section. That section is
   the Release body and the `notes` field of `latest.json`, which the in-app update prompt shows.
3. **CI on the exact commit.** The run fails unless `CI.yml` has a successful run for the tagged
   commit. That run includes `pnpm check` and the PostgreSQL integration tests. Dispatch CI first.
4. **Signing key present.** The run fails before building if `TAURI_SIGNING_PRIVATE_KEY` is empty.
5. **Complete artifacts.** The run fails unless there is exactly one `.dmg`, exactly one
   `.app.tar.gz`, its `.sig` signature, and a written `latest.json`. A Release without a signature
   or `latest.json` would leave every installed copy with no update path.

The concurrency group never cancels a running release. Actions are pinned by commit SHA. The Rust
toolchain is pinned in `rust-toolchain.toml` (also passed to the toolchain action) so that a new
stable lint cannot turn the gates red without a code change.

## Updater signing key

The updater verifies each update against the public key in `tauri.conf.json`
(`plugins.updater.pubkey`). The matching private key and its password are the repository secrets
`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Until both exist, the release
workflow stops before building.

If the private key for the public key now in `tauri.conf.json` is not at hand (it was made on the
previous computer), generate a new pair. No released build (0.1.x) ever offered an update, so a new
key pair breaks nothing:

1. Generate the pair on a trusted computer, with a password:
   `pnpm --filter @cesta/desktop tauri signer generate -w ~/.tauri/cesta-updater.key`
   This writes `cesta-updater.key` (private) and `cesta-updater.key.pub` (public).
2. Put the contents of `cesta-updater.key.pub` into `plugins.updater.pubkey` in
   `apps/desktop/src-tauri/tauri.conf.json`, in a commit before the release.
3. Store the secrets in the repository (Settings → Secrets and variables → Actions), or with the
   GitHub CLI: `gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/cesta-updater.key` and
   `gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (it prompts for the value).
4. Keep an offline backup of the private key and its password (for example in a password manager
   and on an encrypted drive). If the key is lost, installed copies cannot verify any later update
   and must be reinstalled by hand. Never commit the private key.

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

Settings → Operational overview → Desktop updates checks for an update. Cesta also checks once at
startup, quietly. A found update is announced once and offered in Settings with its version and
notes, and is installed only when the user chooses "Install and restart". If the update server
cannot be reached (offline use), the failure is logged to the console and Settings shows a neutral
note, not an error.
