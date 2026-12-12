import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { classifyChanges, classifyRevision } from '../scripts/ci-scope.mjs'

test('only explicit administrative files are exempt; missing metadata fails closed', () => {
  for (const event of ['push', 'pull_request']) {
    assert.equal(classifyChanges(event, ['README.md'], 'ci/test'), 'documentation')
    for (const candidate of [
      'apps/web/public/published.md',
      'AGENTS.md',
      '.github/CODEOWNERS',
      '.github/workflows/ci.yml',
      'package.json',
      'pnpm-lock.yaml',
      'gradle/libs.versions.toml',
      'unknown.md',
    ]) {
      assert.equal(classifyChanges(event, ['README.md', candidate], 'ci/test'), 'full')
    }
    assert.equal(classifyChanges(event, [], 'ci/test'), 'full')
  }
  assert.equal(classifyChanges('workflow_dispatch', ['README.md'], 'ci/test'), 'full')
  assert.equal(classifyChanges('unknown', ['README.md'], 'ci/test'), 'full')
})

test('quick PRs are not release qualification and sensitive changes stay full', () => {
  assert.equal(classifyChanges('pull_request', ['packages/core/src/index.ts'], 'ci/test'), 'quick')
  assert.equal(classifyChanges('push', ['packages/core/src/index.ts']), 'full')
  for (const candidate of [
    'packages/core/src/security.ts',
    'apps/desktop/src-tauri/src/lib.rs',
    'scripts/deploy.mjs',
    'apps/desktop/package.json',
  ]) {
    assert.equal(classifyChanges('pull_request', [candidate], 'ci/test'), 'full')
  }
})

test('history inspection rejects missing commits, empty diffs, deletions and rename-away changes', () => {
  const fixtureRoot = mkdtempSync(join(tmpdir(), 'cesta-ci-scope-'))
  const git = (...args) => execFileSync('git', args, { cwd: fixtureRoot, encoding: 'utf8' }).trim()
  try {
    git('init', '-q')
    git('config', 'user.name', 'CI test')
    git('config', 'user.email', 'ci@example.invalid')
    mkdirSync(join(fixtureRoot, 'docs'))
    writeFileSync(join(fixtureRoot, 'runtime.txt'), 'runtime\n')
    writeFileSync(join(fixtureRoot, 'README.md'), 'initial\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD')
    writeFileSync(join(fixtureRoot, 'README.md'), 'administrative edit\n')
    git('add', '.')
    git('commit', '-qm', 'docs')
    const docs = git('rev-parse', 'HEAD')
    assert.equal(
      classifyRevision('pull_request', base, docs, fixtureRoot, 'ci/test'),
      'documentation',
    )
    assert.equal(classifyRevision('push', base, docs, fixtureRoot), 'documentation')
    assert.equal(classifyRevision('push', base, base, fixtureRoot), 'full')
    assert.equal(classifyRevision('push', 'invalid', docs, fixtureRoot), 'full')
    assert.equal(classifyRevision('push', '0'.repeat(40), docs, fixtureRoot), 'full')
    assert.equal(classifyRevision('push', docs, base, fixtureRoot), 'full')
    git('mv', '-f', 'runtime.txt', 'README.md')
    git('commit', '-qm', 'rename')
    assert.equal(
      classifyRevision('pull_request', docs, git('rev-parse', 'HEAD'), fixtureRoot, 'ci/test'),
      'full',
    )
    git('rm', 'README.md')
    git('commit', '-qm', 'delete')
    assert.equal(classifyRevision('push', docs, git('rev-parse', 'HEAD'), fixtureRoot), 'full')
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
})

test('the stable required job remains bounded and preserves complete checks', () => {
  const ci = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8')
  const bot = readFileSync(new URL('../dependabot.yml', import.meta.url), 'utf8')
  assert.match(ci, /cancel-in-progress: true/)
  assert.match(ci, /timeout-minutes: 30/)
  assert.match(ci, /node --test \.github\/tests\/\*\.test\.mjs/)
  assert.ok(ci.includes('pnpm check'))
  assert.match(ci, /run: pnpm test:release/)
  assert.match(ci, /run: pnpm exec playwright install --with-deps chromium/)
  assert.match(ci, /run_full == 'true'/)
  assert.doesNotMatch(ci, /paths-ignore|continue-on-error|pull_request_target/)
  assert.match(bot, /open-pull-requests-limit: 1/)
  assert.match(bot, /applies-to: security-updates/)
  assert.match(bot, /update-types: \[minor, patch\]/)
  assert.doesNotMatch(bot, /rebase-strategy: disabled|open-pull-requests-limit: 0/)
})
