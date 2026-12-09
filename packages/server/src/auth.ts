import { createHash, randomBytes } from 'node:crypto'

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000
/** A device renewal key lapses this long after it was registered or last used. */
export const RENEWAL_KEY_TTL_MS = 30 * 24 * 60 * 60 * 1000
const DEVICE_KEY_PATTERN = /^[A-Za-z0-9_-]{32,128}$/u

/** Renewal keys are scoped to one Project, so one device can renew in several. */
export function renewalKeyHash(projectId: string, deviceKey: string): string {
  if (!DEVICE_KEY_PATTERN.test(deviceKey)) {
    throw new TypeError('The device key is not valid.')
  }
  return hashOpaqueToken(`${projectId}:${deviceKey}`)
}

export function createOpaqueToken(prefix: 'invite' | 'session'): string {
  return `cesta_${prefix}_${randomBytes(32).toString('base64url')}`
}

export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function canonicalEmail(value: string): string {
  const email = value.trim().toLocaleLowerCase('en-US')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new TypeError('A valid invitation email address is required.')
  }
  return email
}

export function bearerToken(authorization: string | undefined): string | undefined {
  if (!authorization) return undefined
  const match = /^Bearer ([A-Za-z0-9_-]{32,})$/.exec(authorization)
  return match?.[1]
}

const WORKSHOP_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** A short code a participant can type: `CESTA-` and six unambiguous characters. */
export function createWorkshopCode(): string {
  // 256 is a multiple of the 32-character alphabet, so `byte % 32` is unbiased.
  let suffix = ''
  for (const byte of randomBytes(6)) suffix += WORKSHOP_CODE_ALPHABET[byte % 32]
  return `CESTA-${suffix}`
}

export function normalizeWorkshopCode(value: string): string {
  return value.trim().toUpperCase()
}
