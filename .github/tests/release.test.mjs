import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { cargoVersion, releaseNotes, versionMismatches } from '../scripts/release.mjs'

function fixture(versions) {
  const root = mkdtempSync(join(tmpdir(), 'cesta-release-'))
  const write = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  write('package.json', JSON.stringify({ version: versions.root }))
  write('apps/desktop/package.json', JSON.stringify({ version: versions.app }))
  write('packages/domain/package.json', JSON.stringify({ version: versions.package }))
  mkdirSync(join(root, 'packages/no-manifest'), { recursive: true })
  write('apps/desktop/src-tauri/tauri.conf.json', JSON.stringify({ version: versions.tauri }))
  write(
    'apps/desktop/src-tauri/Cargo.toml',
    `[package]\nname = "cesta-desktop"\nversion = "${versions.appCrate}"\n\n[dependencies]\nserde = { version = "1" }\n`,
  )
  write(
    'crates/desktop-native/Cargo.toml',
    `[package]\nname = "cesta-desktop-native"\nversion = "${versions.nativeCrate}"\n`,
  )
  return root
}

const agreeing = {
  root: '0.2.0',
  app: '0.2.0',
  package: '0.2.0',
  tauri: '0.2.0',
  appCrate: '0.2.0',
  nativeCrate: '0.2.0',
}

test('agreeing versions and tag pass', () => {
  const root = fixture(agreeing)
  try {
    assert.deepEqual(versionMismatches(root, 'v0.2.0'), [])
    assert.deepEqual(versionMismatches(root), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a drifting source or a different tag is named', () => {
  const root = fixture({ ...agreeing, tauri: '0.1.1', nativeCrate: '0.1.0' })
  try {
    assert.deepEqual(versionMismatches(root, 'v0.2.0'), [
      'apps/desktop/src-tauri/tauri.conf.json: 0.1.1 (expected 0.2.0)',
      'crates/desktop-native/Cargo.toml: 0.1.0 (expected 0.2.0)',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  const tagged = fixture(agreeing)
  try {
    assert.equal(versionMismatches(tagged, 'v0.2.1').length, 6)
    assert.match(versionMismatches(tagged, 'release-2')[0], /is not v<major>/)
  } finally {
    rmSync(tagged, { recursive: true, force: true })
  }
})

test('the Cargo version is read from the package table only', () => {
  assert.equal(
    cargoVersion('[package]\nname = "a"\nversion = "1.2.3"\n[dependencies]\nx = "9.9.9"\n'),
    '1.2.3',
  )
  assert.equal(cargoVersion('[dependencies]\nversion = "9.9.9"\n'), undefined)
})

test('release notes are the CHANGELOG section of that version', () => {
  const changelog = [
    '# Changelog',
    '',
    '## Unreleased',
    '',
    '- Pending work.',
    '',
    '## 0.2.0 - 2026-12-20',
    '',
    '- Desktop update prompt.',
    '- Chunked uploads.',
    '',
    '## 0.1.1',
    '',
    '- Older.',
  ].join('\n')
  assert.equal(releaseNotes(changelog, '0.2.0'), '- Desktop update prompt.\n- Chunked uploads.')
  assert.equal(releaseNotes(changelog, '0.1.1'), '- Older.')
  assert.equal(releaseNotes(changelog, '0.2'), undefined)
  assert.equal(releaseNotes(changelog, '0.3.0'), undefined)
})
