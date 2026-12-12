import { createReadiness } from './readiness.js'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Pool } from 'pg'
import {
  canonicalEmail,
  hashOpaqueToken,
  HostedWorkflow,
  LocalFilesystemObjectStore,
  PostgresHostedStore,
  requireRestoredPair,
  runPostgresMigrations,
} from '@cesta/server'
import { parseLocale, type StableId } from '@cesta/domain'

export interface ProductionRuntime {
  workflow: HostedWorkflow
  store: PostgresHostedStore
  pool: Pool
  ready(): Promise<boolean>
  close(): Promise<void>
}

const defaultBootstrapIds = {
  workspaceId: 'urn:uuid:019d0000-0000-7000-8000-000000000001' as StableId,
  projectId: 'urn:uuid:019d0000-0000-7000-8000-000000000002' as StableId,
  invitationId: 'urn:uuid:019d0000-0000-7000-8000-000000000003' as StableId,
}

function positiveInteger(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer.`)
  }
  return parsed
}

function stableIdEnvironment(value: string | undefined, fallback: StableId): StableId {
  if (!value) return fallback
  if (
    !/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  ) {
    throw new Error('Bootstrap IDs must be UUIDv7 URNs.')
  }
  return value as StableId
}

async function migrationDirectory(configuredPath: string | undefined): Promise<string> {
  if (configuredPath) return resolve(configuredPath)
  const candidates = [
    resolve('deploy/postgres/migrations'),
    resolve('../../deploy/postgres/migrations'),
    fileURLToPath(new URL('../deploy/postgres/migrations', import.meta.url)),
    fileURLToPath(new URL('../../../deploy/postgres/migrations', import.meta.url)),
  ]
  for (const candidate of new Set(candidates)) {
    const candidateStat = await stat(candidate).catch(() => undefined)
    if (candidateStat?.isDirectory()) return candidate
  }
  throw new Error('Could not locate deploy/postgres/migrations; set CESTA_MIGRATION_DIRECTORY.')
}

export async function createProductionRuntime(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<ProductionRuntime> {
  const databaseUrl = environment.DATABASE_URL
  const objectRoot = environment.CESTA_OBJECT_ROOT
  if (!databaseUrl && !environment.PGHOST) {
    throw new Error('DATABASE_URL or PostgreSQL PG* variables are required for the hosted API.')
  }
  if (!objectRoot) throw new Error('CESTA_OBJECT_ROOT is required for the hosted API.')

  const pool = new Pool({
    ...(databaseUrl ? { connectionString: databaseUrl } : {}),
    ...(environment.PGHOST ? { host: environment.PGHOST } : {}),
    ...(environment.PGPORT ? { port: Number(environment.PGPORT) } : {}),
    ...(environment.PGUSER ? { user: environment.PGUSER } : {}),
    ...(environment.PGPASSWORD ? { password: environment.PGPASSWORD } : {}),
    ...(environment.PGDATABASE ? { database: environment.PGDATABASE } : {}),
    max: positiveInteger(environment.CESTA_DATABASE_POOL_SIZE, 10, 'CESTA_DATABASE_POOL_SIZE'),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(environment.CESTA_DATABASE_SSL === 'true' ? { ssl: { rejectUnauthorized: true } } : {}),
  })

  pool.on('error', () => console.error('[cesta-api] lost idle database connection'))
  try {
    if (environment.CESTA_GENERATION) await requireRestoredPair(pool, objectRoot)
    const directory = await migrationDirectory(environment.CESTA_MIGRATION_DIRECTORY)
    if (environment.CESTA_RUN_MIGRATIONS !== 'false') {
      await runPostgresMigrations(pool, directory)
    }
    const store = new PostgresHostedStore(pool)
    const bootstrapEmail = environment.CESTA_BOOTSTRAP_EMAIL
    const bootstrapToken = environment.CESTA_BOOTSTRAP_INVITE_TOKEN
    if (Boolean(bootstrapEmail) !== Boolean(bootstrapToken)) {
      throw new Error(
        'CESTA_BOOTSTRAP_EMAIL and CESTA_BOOTSTRAP_INVITE_TOKEN must be configured together.',
      )
    }
    if (bootstrapEmail && bootstrapToken) {
      if (bootstrapToken.length < 32) {
        throw new Error('CESTA_BOOTSTRAP_INVITE_TOKEN must contain at least 32 characters.')
      }
      const now = new Date()
      await store.bootstrap({
        workspaceId: stableIdEnvironment(
          environment.CESTA_BOOTSTRAP_WORKSPACE_ID,
          defaultBootstrapIds.workspaceId,
        ),
        projectId: stableIdEnvironment(
          environment.CESTA_BOOTSTRAP_PROJECT_ID,
          defaultBootstrapIds.projectId,
        ),
        invitationId: stableIdEnvironment(
          environment.CESTA_BOOTSTRAP_INVITATION_ID,
          defaultBootstrapIds.invitationId,
        ),
        email: canonicalEmail(bootstrapEmail),
        invitationTokenHash: hashOpaqueToken(bootstrapToken),
        workspaceName: { en: environment.CESTA_WORKSPACE_NAME ?? 'Cesta workspace' },
        projectSlug: environment.CESTA_PROJECT_SLUG ?? 'cesta-pilot',
        projectTitle: { en: environment.CESTA_PROJECT_NAME ?? 'Cesta pilot' },
        defaultLanguage: parseLocale(environment.CESTA_DEFAULT_LANGUAGE),
        defaultVisibility: 'project',
        defaultLocationPrivacy: 'blurred',
        now: now.toISOString(),
        invitationExpiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      })
    }
    const workflow = new HostedWorkflow(store, new LocalFilesystemObjectStore(objectRoot), {
      maxUploadBytes: positiveInteger(
        environment.CESTA_MAX_UPLOAD_BYTES,
        20 * 1024 * 1024 * 1024,
        'CESTA_MAX_UPLOAD_BYTES',
      ),
    })
    return {
      workflow,
      store,
      pool,
      ready: createReadiness(
        pool,
        directory,
        objectRoot,
        environment.CESTA_REQUIRE_WORKER === 'true',
      ),
      close: () => pool.end(),
    }
  } catch (error) {
    await pool.end().catch(() => undefined)
    throw error
  }
}
