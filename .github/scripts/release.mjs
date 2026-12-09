// Release checks for the desktop workflow: every version source agrees with the tag, and the
// release notes come from that version's CHANGELOG section.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Every file that states the release version, relative to the repository root. */
export function versionSources(root) {
  const packageFiles = ['package.json']
  for (const group of ['apps', 'packages']) {
    for (const name of readdirSync(join(root, group)).sort()) {
      const file = join(group, name, 'package.json')
      if (existsSync(join(root, file))) packageFiles.push(file)
    }
  }
  return [
    ...packageFiles.map((file) => ({ file, read: (text) => JSON.parse(text).version })),
    {
      file: 'apps/desktop/src-tauri/tauri.conf.json',
      read: (text) => JSON.parse(text).version,
    },
    { file: 'apps/desktop/src-tauri/Cargo.toml', read: cargoVersion },
    { file: 'crates/desktop-native/Cargo.toml', read: cargoVersion },
  ]
}

/** The `version` of the `[package]` table. */
export function cargoVersion(text) {
  const table = /^\[package\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/mu.exec(text)?.[1] ?? ''
  return /^version\s*=\s*"([^"]+)"\s*$/mu.exec(table)?.[1]
}

/**
 * Returns one line per disagreement: a source whose version differs from the expected one (the
 * tag without its `v`, or else the root package.json).
 */
export function versionMismatches(root, tag) {
  const sources = versionSources(root).map((source) => ({
    file: source.file,
    version: source.read(readFileSync(join(root, source.file), 'utf8')),
  }))
  const expected = tag ? tag.replace(/^v/u, '') : sources[0]?.version
  const problems = []
  if (tag && !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(tag)) {
    problems.push(`tag ${tag} is not v<major>.<minor>.<patch>`)
  }
  for (const source of sources) {
    if (source.version !== expected) {
      problems.push(`${source.file}: ${source.version ?? 'no version'} (expected ${expected})`)
    }
  }
  return problems
}

/** The body of the CHANGELOG section for `version` (`## 0.2.0` or `## 0.2.0 - date`). */
export function releaseNotes(changelog, version) {
  const lines = changelog.split('\n')
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const heading = new RegExp(`^## \\[?${escaped}\\]?(?:\\s|$)`, 'u')
  const start = lines.findIndex((line) => heading.test(line))
  if (start === -1) return undefined
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '))
  const body = lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join('\n')
    .trim()
  return body || undefined
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, argument = ''] = process.argv.slice(2)
  const root = process.cwd()
  if (command === 'versions') {
    const problems = versionMismatches(root, argument || undefined)
    if (problems.length) {
      process.stderr.write(
        `Version sources disagree:\n${problems.map((p) => `  ${p}`).join('\n')}\n`,
      )
      process.exit(1)
    }
    process.stdout.write('All version sources agree.\n')
  } else if (command === 'notes') {
    const notes = releaseNotes(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), argument)
    if (!notes) {
      process.stderr.write(`CHANGELOG.md has no section for ${argument}.\n`)
      process.exit(1)
    }
    process.stdout.write(`${notes}\n`)
  } else {
    process.stderr.write('Usage: release.mjs versions [vX.Y.Z] | notes X.Y.Z\n')
    process.exit(2)
  }
}
