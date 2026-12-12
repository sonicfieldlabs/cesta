export type CestaPluginKind =
  'extractor' | 'analyzer' | 'renderer' | 'listening_adapter' | 'exporter' | 'publication_target'

export type CestaPluginPermission =
  | 'read_metadata'
  | 'read_audio_derivative'
  | 'read_original_audio'
  | 'write_listening_record'
  | 'write_derivative'
  | 'network_access'

export interface CestaPluginManifest {
  apiVersion: 'cesta.plugin/v0.1'
  id: string
  name: string
  version: string
  description: string
  kinds: CestaPluginKind[]
  execution: 'in_process' | 'worker' | 'external'
  permissions: CestaPluginPermission[]
  entrypoint: string
}

export interface CestaPluginRegistration {
  manifest: CestaPluginManifest
  enabled: boolean
  installedAt: string
}

const pluginIdPattern = /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/u
const semverPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u

const kinds: readonly CestaPluginKind[] = [
  'extractor',
  'analyzer',
  'renderer',
  'listening_adapter',
  'exporter',
  'publication_target',
]
const permissions: readonly CestaPluginPermission[] = [
  'read_metadata',
  'read_audio_derivative',
  'read_original_audio',
  'write_listening_record',
  'write_derivative',
  'network_access',
]
export function validatePluginManifest(value: unknown): CestaPluginManifest {
  const manifest = value as CestaPluginManifest
  const fields = ['apiVersion', 'id', 'name', 'version', 'description', 'execution', 'entrypoint']
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    fields.some(
      (key) =>
        !Object.hasOwn(manifest, key) ||
        typeof (value as Record<string, unknown>)[key] !== 'string',
    ) ||
    Object.keys(manifest).some((key) => ![...fields, 'permissions', 'kinds'].includes(key)) ||
    !Object.hasOwn(manifest, 'kinds') ||
    !Array.isArray(manifest.kinds) ||
    !Array.from(manifest.kinds).every((kind) => kinds.includes(kind)) ||
    !Object.hasOwn(manifest, 'permissions') ||
    !Array.isArray(manifest.permissions) ||
    !Array.from(manifest.permissions).every((permission) => permissions.includes(permission)) ||
    !['in_process', 'worker', 'external'].includes(manifest.execution)
  )
    throw new Error('Invalid Cesta plugin manifest fields, kinds, execution or permissions.')
  const issues: string[] = []
  if (manifest.apiVersion !== 'cesta.plugin/v0.1') issues.push('Unsupported plugin API version.')
  if (!pluginIdPattern.test(manifest.id)) issues.push('Plugin ID must be reverse-domain-like.')
  if (!semverPattern.test(manifest.version)) issues.push('Plugin version must be semantic.')
  if (!manifest.name.trim() || !manifest.description.trim())
    issues.push('Plugin metadata is incomplete.')
  if (!manifest.entrypoint.trim()) issues.push('Plugin entrypoint is required.')
  if (!manifest.kinds.length || new Set(manifest.kinds).size !== manifest.kinds.length) {
    issues.push('Plugin kinds must be non-empty and unique.')
  }
  if (new Set(manifest.permissions).size !== manifest.permissions.length) {
    issues.push('Plugin permissions must be unique.')
  }
  if (manifest.execution === 'external' && !manifest.permissions.includes('network_access')) {
    issues.push('An external plugin must declare network_access.')
  }
  if (manifest.execution === 'external') {
    try {
      const url = new URL(manifest.entrypoint)
      if (url.protocol !== 'https:' || url.username || url.password || url.hash)
        issues.push('Use an HTTPS external entrypoint without credentials or fragments.')
    } catch {
      issues.push('Invalid external entrypoint.')
    }
  }
  if (issues.length) throw new Error(`Invalid Cesta plugin manifest: ${issues.join(' ')}`)
  return structuredClone(manifest)
}

export class CestaPluginRegistry {
  private readonly registrations = new Map<string, CestaPluginRegistration>()

  register(manifest: CestaPluginManifest, installedAt = new Date().toISOString()): void {
    const valid = validatePluginManifest(manifest)
    if (this.registrations.has(valid.id))
      throw new Error(`Plugin ${valid.id} is already registered.`)
    this.registrations.set(valid.id, { manifest: valid, enabled: false, installedAt })
  }

  list(): CestaPluginRegistration[] {
    return [...this.registrations.values()].map((entry) => structuredClone(entry))
  }

  setEnabled(id: string, enabled: boolean): void {
    const registration = this.registrations.get(id)
    if (!registration) throw new Error(`Plugin ${id} is not registered.`)
    registration.enabled = enabled
  }
}
