import { pathToFileURL } from 'node:url'
import { buildServer, parseCorsOrigins } from './server.js'
import { createProductionRuntime } from './runtime.js'

export { createProductionRuntime } from './runtime.js'
export { buildServer, parseCorsOrigins } from './server.js'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const runtime = await createProductionRuntime()
  const trustProxyHops = Number(process.env.CESTA_TRUST_PROXY_HOPS ?? 0)
  if (!Number.isSafeInteger(trustProxyHops) || trustProxyHops < 0) {
    throw new Error('CESTA_TRUST_PROXY_HOPS must be a non-negative integer.')
  }
  const server = buildServer({
    workflow: runtime.workflow,
    ready: runtime.ready,
    recordChecksumFailure: () => {
      void runtime.pool
        .query('update cesta.operations set checksum_failures = checksum_failures + 1')
        .catch(() => console.error('[cesta-api] could not record checksum failure'))
    },
    logger: true,
    ...(process.env.CESTA_PUBLIC_APP_ORIGIN
      ? { poolAppOrigin: process.env.CESTA_PUBLIC_APP_ORIGIN }
      : {}),
    ...(trustProxyHops > 0 ? { trustProxyHops } : {}),
    corsOrigins: parseCorsOrigins(process.env.CESTA_CORS_ORIGINS),
  })
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    await server.close().catch(() => undefined)
    await runtime.close().catch(() => undefined)
  }
  process.once('SIGINT', () => void stop())
  process.once('SIGTERM', () => void stop())

  try {
    await server.listen({
      host: process.env.CESTA_API_HOST ?? '0.0.0.0',
      port: Number(process.env.CESTA_API_PORT ?? 4310),
    })
  } catch (error) {
    server.log.error(error)
    await stop()
    process.exitCode = 1
  }
}
