import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { scanCompose } from '../src/hooks/compose-yaml.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A project folder with a folder of keys and a hook file inside it, so that a word with no mark of a path names one of them. */
const ROOT = mkdtempSync(join(tmpdir(), 'compose-map-names-'))
const STORE = join(ROOT, 'scrum')
let counter = 0
function projectWith(compose: string): string {
  counter += 1
  const folder = join(ROOT, `app-${counter}`)
  mkdirSync(join(folder, 'agent-keys'), { recursive: true })
  writeFileSync(join(folder, 'compose.yaml'), compose)
  return folder
}
type Scope = { readonly name: string; readonly word: string; readonly guard: (folder: string) => Parameters<typeof selfGuardReason>[2] }
const SCOPES: readonly Scope[] = [
  { name: 'a folder of keys', word: 'agent-keys', guard: (folder) => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(folder, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true }) },
  { name: 'a file of the project', word: 'hook.json', guard: (folder) => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(ROOT, 'other-keys')], launchers: [] }, refusesUnknownTargets: true, project: { root: folder, files: [join(folder, 'hook.json')] } }) },
]
const isRefused = (scope: Scope, compose: string): boolean => {
  const folder = projectWith(compose)
  return selfGuardReason({ tool_name: 'Bash', cwd: folder, tool_input: { command: 'docker compose up' } }, paths(STORE), scope.guard(folder)) !== null
}
const pathsOf = (text: string): readonly string[] => scanCompose(text).paths

/** The names that an entry of a map of paths may have: the keys of a service and of a build, the keys of a path, and others. */
const NAMES = ['web', 'image', 'volumes', 'ports', 'environment', 'command', 'entrypoint', 'depends_on', 'networks', 'secrets', 'configs', 'services', 'build', 'context', 'dockerfile', 'args', 'target', 'labels', 'restart', 'source', 'file', 'path', 'env_file', 'include', 'extends', 'additional_contexts', 'Image', 'VOLUMES', 'dest', 'output', 'cache-to', 'contexts', 'secret']

/** Every way to write a map of names to paths whose entry named `name` holds `word`, with a service key after it. */
const FORMS = (name: string, word: string): readonly (readonly [string, string])[] => [
  ['block', `services:\n  app:\n    build:\n      additional_contexts:\n        first: ./x\n        ${name}: ${word}\n    image: nginx\n`],
  ['first entry', `services:\n  app:\n    build:\n      additional_contexts:\n        ${name}: ${word}\n        last: ./x\n`],
  ['double quoted name', `services:\n  app:\n    build:\n      additional_contexts:\n        "${name}": ${word}\n`],
  ['single quoted name', `services:\n  app:\n    build:\n      additional_contexts:\n        '${name}': ${word}\n`],
  ['quoted value', `services:\n  app:\n    build:\n      additional_contexts:\n        ${name}: "${word}"\n`],
  ['one space deeper than the key', `services:\n  app:\n    build:\n     additional_contexts:\n      ${name}: ${word}\n`],
  ['flow', `services:\n  app:\n    build:\n      additional_contexts: {first: ./x, ${name}: ${word}}\n    image: nginx\n`],
  ['flow over several lines', `services:\n  app:\n    build:\n      additional_contexts: {\n        first: ./x,\n${name}: ${word}\n      }\n`],
  ['json on one line', `{"services":{"app":{"build":{"additional_contexts":{"first":"./x","${name}":"${word}"},"context":"."}}}}`],
  ['json over lines', `{\n "services": {\n  "app": {\n   "build": {\n    "additional_contexts": {\n     "first": "./x",\n     "${name}": "${word}"\n    },\n    "context": "."\n   }\n  }\n }\n}\n`],
  ['complex key', `services:\n  app:\n    build:\n      additional_contexts:\n        ? ${name}\n        : ${word}\n`],
  ['a comment before the entry', `services:\n  app:\n    build:\n      additional_contexts:\n        # note\n        ${name}: # note\n          ${word}\n`],
  ['a comment at the start of the line before the entry', `services:\n  app:\n    build:\n      additional_contexts:\n# note\n        ${name}: ${word}\n`],
  ...['\r', '\u0085', '\u2028', '\u2029'].map((mark): readonly [string, string] => [`a line ended by ${JSON.stringify(mark)}`, `services:${mark}  app:${mark}    build:${mark}      additional_contexts:${mark}        ${name}: ${word}${mark}    image: nginx${mark}`]),
  ['a quoted brace before the entry', `services:\n  app:\n    build:\n      additional_contexts: {first: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a quoted bracket before the entry', `services:\n  app:\n    build:\n      additional_contexts: {first: "x]", ${name}: ${word}}\n`],
  ['a quoted hash before the entry', `services:\n  app:\n    build:\n      additional_contexts: {first: "a # b", ${name}: ${word}}\n`],
  ['a single quoted brace before the entry', `services:\n  app:\n    build:\n      additional_contexts: {first: 'it''s }', ${name}: ${word}}\n`],
  ['a quote of a name that stands in a word', `services:\n  app:\n    build:\n      additional_contexts:\n        first: it's }\n        ${name}: ${word}\n`],
  ['a quoted text over two lines', `services:\n  app:\n    build:\n      additional_contexts:\n        first: "one\ntwo"\n        ${name}: ${word}\n`],
  ['a flow list', `services:\n  app:\n    build:\n      additional_contexts: [${name}=${word}]\n`],
  ['a flow list over lines', `services:\n  app:\n    build:\n      additional_contexts: [\nfirst=./x,\n${name}=${word}\n]\n    image: nginx\n`],
  ['a quoted text with a key inside', `services:\n  app:\n    build:\n      additional_contexts:\n        first: "one\nimage: two"\n        ${name}: ${word}\n`],
  ['a quote after a bracket', `services:\n  app:\n    build:\n      additional_contexts: ["x}", ${name}=${word}]\n    image: nginx\n`],
  ['quotes after a brace, a colon and a comma', `{"build":{"additional_contexts":{"a}":"b}","c}":"d}","${name}":"${word}"},"context":"."}}`],
  ['an escaped quote before the entry', `services:\n  app:\n    build:\n      additional_contexts: {first: "a\\"}", ${name}: ${word}}\n    image: nginx\n`],
  ['a quote that nothing closes in a comment', `# use the "small image\nservices:\n  app:\n    build:\n      additional_contexts: {first: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a quote that nothing closes in a comment, then a list', `# use the "small image\nservices:\n  app:\n    build:\n      additional_contexts:\n        first: x\n        ${name}: ${word}\n`],
  ['a single quote that nothing closes in a comment', `# the 'old way\nservices:\n  app:\n    build:\n      additional_contexts: {first: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a single quote that nothing closes in a comment, then a list', `# the 'old way\nservices:\n  app:\n    build:\n      additional_contexts:\n        first: x\n        ${name}: ${word}\n`],
  ['a quote that nothing closes in a comment after a key', `x:\n  build: # a "note\nservices:\n  app:\n    build:\n      additional_contexts: {first: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a quote that nothing closes in a comment after a key, then a list', `x:\n  build: # a "note\nservices:\n  app:\n    build:\n      additional_contexts:\n        first: x\n        ${name}: ${word}\n`],
  ['a quote that nothing closes in a plain value', `  command: echo "hi\nservices:\n  app:\n    build:\n      additional_contexts: {first: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a quote that nothing closes in a plain value, then a list', `  command: echo "hi\nservices:\n  app:\n    build:\n      additional_contexts:\n        first: x\n        ${name}: ${word}\n`],
  ['a single quote that nothing closes in a plain value', `  command: grep ' x\nservices:\n  app:\n    build:\n      additional_contexts: {first: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a single quote that nothing closes in a plain value, then a list', `  command: grep ' x\nservices:\n  app:\n    build:\n      additional_contexts:\n        first: x\n        ${name}: ${word}\n`],
  ['a quote that nothing closes in the middle of a value', `  size: 5 " wide\nservices:\n  app:\n    build:\n      additional_contexts: {first: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a quote that nothing closes in the middle of a value, then a list', `  size: 5 " wide\nservices:\n  app:\n    build:\n      additional_contexts:\n        first: x\n        ${name}: ${word}\n`],
  ['a quote that nothing closes in a block of text', `  command: |\n    echo "it is\nservices:\n  app:\n    build:\n      additional_contexts: {first: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a quote that nothing closes in a block of text, then a list', `  command: |\n    echo "it is\nservices:\n  app:\n    build:\n      additional_contexts:\n        first: x\n        ${name}: ${word}\n`],
  ['a quote that nothing closes in a comment in a block of text', `  command: |\n    # don't "quote\nservices:\n  app:\n    build:\n      additional_contexts: {first: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a quote that nothing closes in a comment in a block of text, then a list', `  command: |\n    # don't "quote\nservices:\n  app:\n    build:\n      additional_contexts:\n        first: x\n        ${name}: ${word}\n`],
  ['a tag and an anchor before a quote', `services:\n  app:\n    build:\n      additional_contexts: {first: !!str "x}", second: &a "y]", ${name}: ${word}}\n`],
  ['a quote at the start of a line of a block of text, then a list', `  command: |\n    "it is\nservices:\n  app:\n    build:\n      additional_contexts:\n        first: x\n        ${name}: ${word}\n`],
  ['a single quote at the start of a line of a block of text, then a list', `  command: |\n    'it is\nservices:\n  app:\n    build:\n      additional_contexts:\n        first: x\n        ${name}: ${word}\n`],
  ['a quote that opens in a comment after a comma', `x: 1\n# note, "y\nservices:\n  app:\n    build:\n      additional_contexts: {first: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a hash that stands in a word before a quoted brace', `services:\n  app:\n    build:\n      additional_contexts: {first: a#b, second: "x}", ${name}: ${word}}\n    image: nginx\n`],
  ['a single quoted text before a brace that a double quoted brace follows', `services:\n  app:\n    build:\n      additional_contexts: 'q' {first: "x}", ${name}: ${word}}\n`],
  ['an item of a list', `services:\n  app:\n    build:\n      additional_contexts:\n        - ${name}=${word}\n`],
  ['an item of a list, level with the key', `services:\n  app:\n    build:\n      additional_contexts:\n      - ${name}=${word}\n`],
  ['the name spelled with an escape', `services:\n  app:\n    build:\n      additional_contexts:\n        "\\u${name.charCodeAt(0).toString(16).padStart(4, '0')}${name.slice(1)}": ${word}\n`],
]

describe('the paths of a map of names to paths in a file of services', () => {
  for (const scope of SCOPES) {
    it(`are judged for every name an entry may have, in every form of the map: ${scope.name}`, () => {
      for (const name of NAMES) for (const [form, compose] of FORMS(name, scope.word)) assert.ok(isRefused(scope, compose), `${name} | ${form}`)
    })
  }
  it('are found in a file that holds a long word with many quotes, in a short time', () => {
    for (const word of [`x${'"a'.repeat(10000)}`, `x${"it's".repeat(5000)}`]) {
      const began = Date.now()
      const text = `services:\n  app:\n    command: ${word}\n    build:\n      additional_contexts:\n        web: holder\n`
      assert.ok(pathsOf(text).includes('holder'))
      assert.ok(Date.now() - began < 1500)
    }
  })
  it('are the paths of a quoted text that starts after each mark that a value may follow', () => {
    const inMap = (line: string): string => `services:\n  app:\n    build:\n      additional_contexts:\n${line}\n`
    const texts: readonly (readonly [string, string])[] = [
      ['a dash', inMap('        - "a # b" holder')],
      ['a question mark', inMap('        ? "a # b" holder')],
      ['a tab', 'services:\n  app:\n    build:\n      additional_contexts: [x,\t"a # b" holder]\n'],
      ['the start of the file', '"a # b": {additional_contexts: {web: holder}}\n'],
      ['the start of a line', 'x: 1\n"a # b": {additional_contexts: {web: holder}}\n'],
    ]
    for (const [form, text] of texts) assert.ok(pathsOf(text).includes('holder'), form)
  })
  it('are the paths of a word that is spelled like the key of a path, in a text, as that key', () => {
    assert.ok(pathsOf('services:\n  app:\n    x-note: |\n      context # c\n      holder\n').includes('holder'))
  })
  it('are the paths that end at the brace that closes it, whatever braces and brackets are quoted in it', () => {
    for (const quoted of ['"{}"', '"[]"']) assert.equal(pathsOf(`services:\n  app:\n    build:\n      additional_contexts: {more: ${quoted}}\n    image: later\n`).includes('later'), false, quoted)
  })
  it('are the paths of the entries and nothing after the map', () => {
    for (const name of NAMES) assert.ok(pathsOf(`additional_contexts:\n  ${name}: bare\n`).includes('bare'), name)
    assert.equal(pathsOf('services:\n  app:\n    build:\n      additional_contexts:\n        more: first\n    image: later\n').includes('later'), false)
    assert.equal(pathsOf('services:\n  app:\n    build:\n      additional_contexts: {more: first}\n    image: later\n').includes('later'), false)
    assert.equal(pathsOf('{"build":{"additional_contexts":{"more":"first"},"image":"later"}}').includes('later'), false)
    assert.equal(pathsOf('services:\n  app:\n    build:\n      additional_contexts: {more: "x}"}\n    image: later\n').includes('later'), false)
    assert.equal(pathsOf('services:\n  app:\n    build:\n      additional_contexts: [more=first]\n    image: later\n').includes('later'), false)
    assert.ok(pathsOf('"x # y": ./holder\n').includes('./holder'))
    for (const after of ['  - image: later\n', '-x: later\n', 'a : later\n', 'a: later\n']) assert.equal(pathsOf(`services:\n  app:\n    build:\n      additional_contexts:\n        more: first\n${after}`).includes('later'), false, after)
    for (const after of ['-x: later\n', 'a : later\n', 'a: later\n']) assert.equal(pathsOf(`additional_contexts:\n  more: first\n${after}`).includes('later'), false, after)
  })
})
