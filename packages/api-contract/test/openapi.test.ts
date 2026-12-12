import appPackage from '../package.json' with { type: 'json' }
import { describe, expect, it } from 'vitest'
import { openApiDocument } from '../src/index.js'

function objectEntries(value: unknown): Array<[string, unknown]> {
  return typeof value === 'object' && value !== null ? Object.entries(value) : []
}

function localReferences(value: unknown): string[] {
  const references: string[] = []
  for (const [key, entry] of objectEntries(value)) {
    if (key === '$ref' && typeof entry === 'string' && entry.startsWith('#/')) {
      references.push(entry)
    } else {
      references.push(...localReferences(entry))
    }
  }
  return references
}

function resolveReference(reference: string): unknown {
  return reference
    .slice(2)
    .split('/')
    .reduce<unknown>((current, segment) => {
      const decoded = segment.replaceAll('~1', '/').replaceAll('~0', '~')
      return Object.fromEntries(objectEntries(current))[decoded]
    }, openApiDocument)
}

describe('OpenAPI contract', () => {
  it('advertises the package version separately from the archive schema', () => {
    expect(openApiDocument.info.version).toBe(appPackage.version)
  })

  it('serializes with resolvable local references and unique operation IDs', () => {
    expect(() => JSON.stringify(openApiDocument)).not.toThrow()
    for (const reference of new Set(localReferences(openApiDocument))) {
      expect(resolveReference(reference), 'unresolved ' + reference).toBeDefined()
    }

    const operationIds = Object.values(openApiDocument.paths).flatMap((path) =>
      objectEntries(path).flatMap(([, operation]) => {
        const value = Object.fromEntries(objectEntries(operation)).operationId
        return typeof value === 'string' ? [value] : []
      }),
    )
    expect(new Set(operationIds).size).toBe(operationIds.length)
  })

  it('describes the response envelopes returned by the hosted API', () => {
    expect(
      openApiDocument.paths['/auth/invitations/accept'].post.responses['201'].content[
        'application/json'
      ].schema.$ref,
    ).toBe('#/components/schemas/SessionEnvelope')
    expect(
      openApiDocument.paths['/items'].post.responses['201'].content['application/json'].schema.$ref,
    ).toBe('#/components/schemas/ItemEnvelope')
  })
})
