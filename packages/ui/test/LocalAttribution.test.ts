import { describe, expect, it } from 'vitest'
import { seedUsers, seedWorkspace } from '@cesta/testing'
import { loadLocalAttribution, LOCAL_ATTRIBUTION_KEY } from '../src/features/attribution/store.js'

describe('account-free attribution', () => {
  it('migrates archival IDs without copying credentials or contact data', () => {
    const legacy = JSON.stringify({
      accounts: [{ profile: seedUsers[0], email: 'private@example.test', username: 'old' }],
    })
    const values = new Map([['cesta.ui.identity.v0.1', legacy]])
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
    }
    const profile = loadLocalAttribution(storage, seedUsers, seedWorkspace)
    expect(profile.id).toBe(seedUsers[0]!.id)
    expect(profile.actorId).toBe(seedUsers[0]!.actorId)
    expect(values.get(LOCAL_ATTRIBUTION_KEY)).not.toContain('private@example.test')
    expect(values.get('cesta.ui.identity.v0.1')).toBe(legacy)
    expect(loadLocalAttribution(storage, [], seedWorkspace).id).toBe(profile.id)
  })
  it('works without existing users, credentials, or available storage', () => {
    const profile = loadLocalAttribution(undefined, [], seedWorkspace)
    expect(profile.displayName).toBe('Local contributor')
    expect(profile.id).toMatch(/^urn:uuid:/)
  })
})
