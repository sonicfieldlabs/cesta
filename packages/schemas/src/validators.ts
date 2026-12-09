// Loaded on the first validation, not at startup: the generated validators and the schema
// documents they were built from are about 560 kB.
import type { ValidateFunction } from 'ajv/dist/2020.js'
import * as validators from './generated-validators.js'
import { schemas } from './schemaDocuments.js'

export type SchemaName = keyof typeof schemas

export const validatorsByName: Readonly<Record<SchemaName, ValidateFunction>> = validators

export const validatorsById: ReadonlyMap<string, ValidateFunction> = new Map(
  Object.entries(schemas).map(([name, schema]) => [schema.$id, validators[name as SchemaName]]),
)
