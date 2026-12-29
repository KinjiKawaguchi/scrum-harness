import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { scanCompose } from '../src/hooks/compose-yaml.ts'

const CASES: readonly (readonly [string, string])[] = [
  ['a path', 'services:\n  app:\n    build: ${SRC}\n'],
  ['a file that is included', 'include:\n  - path: ${SRC}\n'],
  ['a file of settings that is not required', 'services:\n  app:\n    env_file:\n      - path: ${SRC}\n        required: false\n'],
]

const found = (text: string, value: string): readonly string[] => {
  const scanned = scanCompose(text, new Map([['SRC', value]]))
  return [...scanned.paths, ...scanned.files, ...scanned.softFiles]
}

describe('a value with a blank in it, in a file of services', () => {
  for (const [form, text] of CASES) {
    for (const [kind, value] of [['a space', 'a b'], ['a tab', 'a\tb']] as const) {
      it(`is found as one name, with a blank in it: ${form}, with ${kind}`, () => {
        const names = found(text, value)
        assert.ok(names.includes('a b'), JSON.stringify(names))
        assert.ok(names.every((name) => !name.includes('\u0001')), JSON.stringify(names))
      })
    }
  }
  it('is found in each list that the names are given in', () => {
    const scanned = scanCompose(CASES[1]?.[1] ?? '', new Map([['SRC', 'a b']]))
    assert.ok(scanned.paths.includes('a b') && scanned.files.includes('a b'))
    assert.ok(scanCompose(CASES[2]?.[1] ?? '', new Map([['SRC', 'a b']])).softFiles.includes('a b'))
  })
})
