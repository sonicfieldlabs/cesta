// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// `!important` is kept for three purposes only: the screen-reader-only utility, the reduced
// motion override, and the keyboard focus ring (with the main area's opt-out from it). Any other
// rule wins by specificity and order.
const allowed: Record<string, string[]> = {
  '.sr-only': [
    'position',
    'width',
    'height',
    'padding',
    'margin',
    'overflow',
    'clip',
    'white-space',
    'border',
  ],
  '*, *::before, *::after': [
    'scroll-behavior',
    'transition-duration',
    'animation-duration',
    'animation-iteration-count',
  ],
  ':focus-visible, button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible, [tabindex]:focus-visible':
    ['outline'],
  '.app-main:focus': ['outline'],
}

it('uses !important only for accessibility overrides', () => {
  const directory = new URL('../src/styles/', import.meta.url)
  const found: Record<string, string[]> = {}
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.css'))) {
    const css = readFileSync(new URL(file, directory), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '')
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      const properties = [...rule[2]!.matchAll(/([\w-]+)\s*:[^;]*!important/gu)].map(
        (match) => match[1]!,
      )
      if (properties.length === 0) continue
      const selector = rule[1]!
        .trim()
        .split(/\s*,\s*/u)
        .join(', ')
      found[selector] = [...(found[selector] ?? []), ...properties]
    }
  }
  expect(found).toEqual(allowed)
})
