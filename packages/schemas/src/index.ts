import type { ErrorObject, ValidateFunction } from 'ajv/dist/2020.js'
import type * as LoadedValidatorsModule from './validators.js'
import type { SchemaName } from './validators.js'

// The documents are re-exported for tools and tests; validation does not need them up front.
export { schemas } from './schemaDocuments.js'

export interface SchemaIssue {
  path: string
  message: string
  keyword: string
}

export interface SchemaValidationResult {
  valid: boolean
  issues: SchemaIssue[]
}

type LoadedValidators = typeof LoadedValidatorsModule

let loadedValidators: Promise<LoadedValidators> | undefined

/**
 * The generated validators are a separate chunk, fetched on the first validation. A failed load
 * is not cached, so the next validation tries again.
 */
function loadValidators(): Promise<LoadedValidators> {
  loadedValidators ??= import('./validators.js').catch((error: unknown) => {
    loadedValidators = undefined
    throw error
  })
  return loadedValidators
}

/** Fetches the validators ahead of a validation, for example while a file is being read. */
export async function preloadSchemaValidators(): Promise<void> {
  await loadValidators()
}

function issuesFrom(errors: ErrorObject[] | null | undefined): SchemaIssue[] {
  return (errors ?? []).map((error) => ({
    path: error.instancePath || '/',
    message: error.message ?? 'Schema validation failed.',
    keyword: error.keyword,
  }))
}

export async function validateById(
  schemaId: string,
  value: unknown,
): Promise<SchemaValidationResult> {
  const validator = (await loadValidators()).validatorsById.get(schemaId)
  if (!validator) throw new Error(`Unknown Cesta schema: ${schemaId}`)
  return run(validator, value)
}

async function validateNamed(name: SchemaName, value: unknown): Promise<SchemaValidationResult> {
  return run((await loadValidators()).validatorsByName[name], value)
}

function run(validator: ValidateFunction, value: unknown): SchemaValidationResult {
  const valid = validator(value)
  return { valid: Boolean(valid), issues: issuesFrom(validator.errors) }
}

export function validateItemSidecar(value: unknown): Promise<SchemaValidationResult> {
  return validateNamed('item', value)
}

export function validateProjectBundle(value: unknown): Promise<SchemaValidationResult> {
  return validateNamed('bundle', value)
}

export function validateProjectTemplate(value: unknown): Promise<SchemaValidationResult> {
  return validateNamed('metadataTemplate', value)
}

export function validateAudioEditRecipe(value: unknown): Promise<SchemaValidationResult> {
  return validateNamed('audioEditRecipe', value)
}

export function validateAgentIdentity(value: unknown): Promise<SchemaValidationResult> {
  return validateNamed('agentIdentity', value)
}

export function validateResearchIntegrationPolicy(value: unknown): Promise<SchemaValidationResult> {
  return validateNamed('researchIntegrationPolicy', value)
}
