import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Pool } from 'pg'

export interface AppliedMigration {
  version: string
  sha256: string
  applied: boolean
}

export async function runPostgresMigrations(
  pool: Pool,
  migrationDirectory: string,
): Promise<AppliedMigration[]> {
  const directory = resolve(migrationDirectory)
  const files = (await readdir(directory))
    .filter((file) => /^\d+_[a-z0-9_]+\.sql$/.test(file))
    .sort((left, right) => left.localeCompare(right))
  if (files.length === 0) throw new Error(`No PostgreSQL migrations found in ${directory}.`)

  await pool.query('create schema if not exists cesta')
  await pool.query(`
    create table if not exists cesta.schema_migrations (
      version text primary key,
      sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
      applied_at timestamptz not null default now()
    )
  `)

  const results: AppliedMigration[] = []
  for (const file of files) {
    const sql = await readFile(resolve(directory, file), 'utf8')
    const sha256 = createHash('sha256').update(sql, 'utf8').digest('hex')
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query("select pg_advisory_xact_lock(hashtext('cesta.schema_migrations'))")
      const existing = await client.query<{ sha256: string }>(
        'select sha256 from cesta.schema_migrations where version = $1',
        [file],
      )
      if (existing.rows[0]) {
        if (existing.rows[0].sha256 !== sha256) {
          throw new Error(`Applied migration ${file} no longer matches its recorded SHA-256.`)
        }
        await client.query('commit')
        results.push({ version: file, sha256, applied: false })
        continue
      }
      await client.query(sql)
      await client.query('insert into cesta.schema_migrations (version, sha256) values ($1, $2)', [
        file,
        sha256,
      ])
      await client.query('commit')
      results.push({ version: file, sha256, applied: true })
    } catch (error) {
      await client.query('rollback').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }
  return results
}
