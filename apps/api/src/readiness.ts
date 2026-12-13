import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { expectedMigrations } from '@cesta/server'

export function createReadiness(
  pool: Pool,
  directory: string,
  root: string,
  requireWorker: boolean,
) {
  let expected: Awaited<ReturnType<typeof expectedMigrations>> | undefined
  async function probe() {
    expected ??= await expectedMigrations(directory)
    const applied = await pool.query<{ version: string; sha256: string }>(
      'select version,sha256 from cesta.schema_migrations',
    )
    const actual = new Map(applied.rows.map((row) => [row.version, row.sha256]))
    if (
      actual.size !== expected.length ||
      !expected.every((m) => actual.get(m.version) === m.sha256)
    )
      return false
    if (requireWorker) {
      const age = Date.now() - (await stat(join(root, '.cesta-worker'))).mtimeMs
      if (age < -5000 || age > 90000) return false
    }
    // Check directory existence and read/write permission without creating/unlinking
    // temporary probe files inside CESTA_OBJECT_ROOT every second.
    const rootStat = await stat(root)
    if (!rootStat.isDirectory()) return false
    await access(root, constants.R_OK | constants.W_OK)
    return true
  }
  // Coalesce public probes. A stalled filesystem or pool must not accumulate work.
  let pending: Promise<boolean> | undefined
  let next = 0
  return async () => {
    if (!pending || Date.now() >= next) {
      next = Infinity
      pending = probe()
        .catch(() => false)
        .finally(() => {
          next = Date.now() + 1000
        })
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        pending,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 3000)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}
