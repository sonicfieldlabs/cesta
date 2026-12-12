import { isIPv4 } from 'node:net'

export const base = new URL(process.env.CESTA_SMOKE_BASE_URL ?? 'http://localhost:18080')
export const stateFile = process.env.CESTA_SMOKE_STATE_FILE
const loopback =
  base.hostname === 'localhost' || (isIPv4(base.hostname) && base.hostname.startsWith('127.'))
if (
  process.env.CESTA_DISPOSABLE_SMOKE !== '1' ||
  !loopback ||
  !['https:', 'http:'].includes(base.protocol) ||
  base.href !== base.origin + '/'
)
  throw new Error('Use a disposable loopback origin with CESTA_DISPOSABLE_SMOKE=1.')
if (!stateFile) throw new Error('Set CESTA_SMOKE_STATE_FILE in a private temporary directory.')
