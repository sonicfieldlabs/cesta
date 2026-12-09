import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

describe('precompiled schema validators', () => {
  it('validate with string code generation disabled, as in the packaged desktop CSP', () => {
    const moduleUrl = new URL('../src/generated-validators.js', import.meta.url).href
    const output = execFileSync(
      process.execPath,
      [
        '--disallow-code-generation-from-strings',
        '--input-type=module',
        '-e',
        `const { item } = await import(${JSON.stringify(moduleUrl)}); if (item({})) process.exit(1); process.stdout.write('ok')`,
      ],
      { encoding: 'utf8' },
    )
    expect(output).toBe('ok')
  })
})
