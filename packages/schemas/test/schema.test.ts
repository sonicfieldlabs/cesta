import { describe, expect, it } from 'vitest'
import itemExample from '../../../schemas/examples/item-listening.valid.json'
import editRecipeExample from '../../../schemas/examples/audio-edit-recipe.valid.json'
import agentIdentityExample from '../../../schemas/examples/agent-identity.valid.json'
import metadataTemplateExample from '../../../schemas/examples/metadata-template.valid.json'
import researchPolicyExample from '../../../schemas/examples/research-integration-policy.valid.json'
import bundleExample from '../../../schemas/examples/project-bundle.valid.json'
import {
  schemas,
  validateById,
  validateAudioEditRecipe,
  validateAgentIdentity,
  validateItemSidecar,
  validateProjectBundle,
  validateProjectTemplate,
  validateResearchIntegrationPolicy,
} from '../src/index.js'

describe('Cesta JSON Schema 2020-12 contracts', () => {
  it('publishes versioned Draft 2020-12 schemas', () => {
    for (const schema of Object.values(schemas)) {
      expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
      expect(schema.$id).toContain('/schemas/0.1.0/')
    }
  })

  it('validates the published Item and project bundle examples', async () => {
    expect(await validateItemSidecar(itemExample)).toEqual({ valid: true, issues: [] })
    expect(await validateProjectBundle(bundleExample)).toEqual({ valid: true, issues: [] })
  })

  it('validates bilingual metadata templates and rejects incomplete field labels', async () => {
    expect(await validateProjectTemplate(metadataTemplateExample)).toEqual({
      valid: true,
      issues: [],
    })

    const invalid = structuredClone(metadataTemplateExample)
    delete (invalid.fields[0]!.label as { es?: string }).es
    const result = await validateProjectTemplate(invalid)
    expect(result.valid).toBe(false)
    expect(result.issues.some((issue) => issue.path === '/fields/0/label')).toBe(true)
  })

  it('validates a versioned non-destructive audio recipe', async () => {
    expect(await validateAudioEditRecipe(editRecipeExample)).toEqual({ valid: true, issues: [] })
  })

  it('validates optional Agent Identities and explicit external-processing policy', async () => {
    expect(await validateAgentIdentity(agentIdentityExample)).toEqual({ valid: true, issues: [] })
    expect(await validateResearchIntegrationPolicy(researchPolicyExample)).toEqual({
      valid: true,
      issues: [],
    })
  })

  it('rejects non-UUIDv7 record identifiers', async () => {
    const invalid = structuredClone(itemExample) as Record<string, unknown>
    invalid.id = 'item-1'
    const result = await validateById(schemas.item.$id, invalid)
    expect(result.valid).toBe(false)
    expect(result.issues.some((issue) => issue.path === '/id')).toBe(true)
  })

  it('rejects false heard claims and machine-authored revision links', async () => {
    const invalid = structuredClone(itemExample) as unknown as {
      listening_records: Array<Record<string, unknown>>
    }
    const record = invalid.listening_records[0]!
    record.actor_kind = 'agent'
    record.authorship = 'machine'
    record.revises_record_id = 'urn:uuid:019c0000-0000-7000-8000-000000000299'
    record.epistemic_summary = ['heard']
    record.agent_provenance = {
      model: 'fixture',
      model_version: '1',
      provider_or_runtime: 'local-test',
      harness: 'schema-test',
      executed_at: '2026-08-11T12:00:00.000Z',
    }

    const result = await validateItemSidecar(invalid)
    expect(result.valid).toBe(false)
    expect(
      result.issues.some(
        (issue) =>
          issue.path === '/listening_records/0' ||
          issue.path === '/listening_records/0/epistemic_summary',
      ),
    ).toBe(true)
  })
})
