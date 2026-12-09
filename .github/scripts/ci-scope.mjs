import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// Administrative files only. Content, contracts, rights and unknown paths
// always retain their relevant validation. No workflow-level paths-ignore.
const administrativeDocs = new Set(['README.md'])
const quickPaths =
  /^(?:apps\/(?:web|desktop|api|cli)|packages\/[^/]+)\/(?:src|tests?)\/.+\.(?:tsx?|jsx?|css|svg|png|jpe?g|webp)$/
const sensitivePaths =
  /(auth|account|security|storage|sync|permission|upload|native|ffmpeg|capture|recording)/i
const protectedContributions = false

export function classifyChanges(event, paths, headRef = '') {
  if (!['push', 'pull_request'].includes(event) || paths.length === 0) return 'full'
  if (
    protectedContributions &&
    event === 'pull_request' &&
    (!headRef || headRef.startsWith('contribution/'))
  )
    return 'full'
  if (paths.every((candidate) => administrativeDocs.has(candidate))) return 'documentation'
  // Main is the release candidate. A successful quick PR is not qualification.
  if (event === 'push' || !quickPaths) return 'full'
  return paths.every(
    (candidate) =>
      administrativeDocs.has(candidate) ||
      (quickPaths.test(candidate) && !sensitivePaths.test(candidate)),
  )
    ? 'quick'
    : 'full'
}

export function classifyRevision(event, base, head, cwd = process.cwd(), headRef = '') {
  if (
    !['push', 'pull_request'].includes(event) ||
    !/^[0-9a-f]{40}$/.test(base) ||
    !/^[0-9a-f]{40}$/.test(head)
  )
    return 'full'
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', base, head], { cwd, stdio: 'ignore' })
    // Deletions and rename-away changes are not an administrative exemption.
    const deleted = execFileSync(
      'git',
      ['diff', '--no-renames', '--diff-filter=D', '--name-only', '-z', base, head],
      { cwd, encoding: 'utf8' },
    )
    if (deleted) return 'full'
    const paths = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, head], {
      cwd,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean)
    return classifyChanges(event, paths, headRef)
  } catch {
    return 'full'
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base = '', head = '', event = ''] = process.argv.slice(2)
  const scope = classifyRevision(
    event,
    base,
    head,
    process.cwd(),
    process.env.GITHUB_HEAD_REF || '',
  )
  process.stdout.write(
    `scope=${scope}\nrun_checks=${scope !== 'documentation'}\nrun_full=${scope === 'full'}\n`,
  )
  process.stderr.write(`CI scope: ${scope}\n`)
}
