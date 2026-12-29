import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { scanCompose } from '../src/hooks/compose-yaml.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A project folder with the folder of the keys inside it, so that a word with no mark of a path names the keys. */
const ROOT = mkdtempSync(join(tmpdir(), 'compose-forms-'))
let counter = 0
function projectWithKeys(compose: string): string {
  counter += 1
  const folder = join(ROOT, `app-${counter}`)
  mkdirSync(join(folder, 'agent-keys'), { recursive: true })
  writeFileSync(join(folder, 'compose.yaml'), compose)
  return folder
}
const isRefused = (folder: string, command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: folder, tool_input: { command } }, paths(join(ROOT, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(folder, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true }) !== null
const pathsOf = (text: string): readonly string[] => scanCompose(text).paths

describe('a word with no mark of a path in a file of services', () => {
  it('counts for every item of a list that follows a key of a path, not only for the first', () => {
    for (const text of ['env_file:\n  - a.env\n  - bare\nimage: i\n', 'env_file: [a.env, bare]\n', 'label_file:\n  - a\n  - bare\n', 'cache_from:\n  - a\n  - b\n  - bare\n']) assert.ok(pathsOf(text).includes('bare'), text)
  })
  it('counts after an anchor, a tag and a comment that stand between the key and the value', () => {
    for (const text of ['source: &x bare\n', 'source: !!str bare\n', 'source: # note\n  bare\n', 'source: &x # note\n  bare\n', 'source: !!str &x # note two\n  bare\n', 'source:\n  # note\n  bare\n']) assert.ok(pathsOf(text).includes('bare'), JSON.stringify(text))
  })
  it('counts for every name of a map of paths, up to the next key of a service', () => {
    assert.ok(pathsOf('additional_contexts:\n  more: first\n  other: second\nimage: x\n').includes('second'))
    assert.ok(pathsOf('additional_contexts: {more: first, other: second}\n').includes('second'))
    assert.equal(pathsOf('additional_contexts:\n  more: first\nimage: x\n').includes('x'), false)
  })
  it('is judged as the guard judges a path, in a file of services that the command reads', () => {
    for (const compose of ['services:\n  w:\n    env_file:\n      - a.env\n      - agent-keys\n', 'services:\n  w:\n    build:\n      context: &c # note\n        agent-keys\n', 'services:\n  w:\n    build:\n      additional_contexts:\n        one: a\n        two: agent-keys\n']) {
      assert.ok(isRefused(projectWithKeys(compose), 'docker compose up'), compose)
    }
  })
  it('is let go where no key of a path stands before it', () => {
    for (const text of ['services:\n  w:\n    image: nginx\n    command: foo\n    ports:\n      - 80:80\n', 'build:\n  context: ./x\n  args:\n    A: bare\n  target: t\n']) assert.equal(pathsOf(text).includes('bare') || pathsOf(text).includes('nginx') || pathsOf(text).includes('foo'), false, text)
  })
})

describe('the words after a key of a path that are no path', () => {
  it('are the words of a comment, with any end of line', () => {
    assert.deepEqual(pathsOf('source: ./a # keys here\nimage: x\n'), ['./a'])
    assert.deepEqual(pathsOf('env_file:\n  - a.env # keys here\n  - b.env\n'), ['a.env', 'b.env'])
    assert.deepEqual(pathsOf('source: ./a # note\rimage: nginx\r'), ['./a'])
    assert.deepEqual(pathsOf('source: ./a\r# note\rimage: nginx\r'), ['./a'])
    assert.deepEqual(pathsOf('source: ./a # note\u2028image: nginx\n'), ['./a'])
  })
  it('are not the words of a comment that ends at a line break of any kind, and a quoted word that starts with a hash mark is no comment', () => {
    for (const text of ['# note\rsource: bare\r', 'source: ./a # note\rsource: bare\r', 'source: ./a # note\r\nsource: bare\r\n']) assert.ok(pathsOf(text).includes('bare'), JSON.stringify(text))
    assert.ok(pathsOf('source: "#bare"\n').includes('#bare'))
    assert.ok(pathsOf('source: [a, "#bare"]\n').includes('#bare'))
  })
  it('end at a line break that the reader of the program knows, however far it goes on', () => {
    for (const mark of ['\r', '\u2028', '\u2029', '\u0085']) {
      assert.ok(pathsOf(`# note${mark}build: holder\n`).includes('holder'), JSON.stringify(mark))
      assert.ok(pathsOf(`env_file:\n  - a.env # note${mark}  - bare\n`).includes('bare'), JSON.stringify(mark))
      assert.ok(pathsOf(`build: holder${mark}image: nginx\n`).includes('holder'), JSON.stringify(mark))
    }
    assert.equal(pathsOf('env_file:\n  - a.env # note\n  - bare\n').includes('bare'), true)
    assert.ok(pathsOf(`image: i${' #'.repeat(20000)}\nbuild: holder\n`).includes('holder'))
  })
  it('are the words of a service that follows a map of paths', () => {
    assert.deepEqual(pathsOf('additional_contexts:\n  more: first\nservices:\n  web:\n    foo: bar\n'), ['first'])
  })
})

describe('a word that a lone colon follows', () => {
  it('is a path where it looks like one, as it is without the colon', () => {
    for (const text of ['x: /etc/keys :\n', 'image: i /etc/keys : y\n', 'a /etc/keys : b\n']) assert.ok(pathsOf(text).includes('/etc/keys'), text)
  })
})

describe('a hash mark in a quoted text', () => {
  const HOLDER = 'holder'
  it('starts no comment, in a file on one line, in quotes of both kinds, and in a list', () => {
    for (const text of [
      `{"services":{"w":{"labels":{"a":"issue #3"},"build":{"context":"${HOLDER}"}}}}`,
      `{'services':{'w':{'labels':{'a':'issue #3'},'build':{'context':'${HOLDER}'}}}}`,
      `labels: ["a #b", "x"]\nbuild: ${HOLDER}\n`,
      `x: "a #b"\nextends: {file: ${HOLDER}}\n`,
    ]) assert.ok(pathsOf(text).includes(HOLDER), text)
  })
  it('starts no comment before a file that is named, or that an include lists', () => {
    for (const text of ['x: "a #b"\nextends: {file: other}\n', 'include: ["a #b.yaml", other]\n']) assert.ok([...scanCompose(text).files, ...scanCompose(text).softFiles].includes('other'), text)
  })
  it('is read in a value that a file of settings gives', () => {
    const env = new Map([['NOTE', 'issue #3']])
    assert.ok(scanCompose('labels: ["${NOTE}"]\nbuild: holder\n', env).paths.includes('holder'))
  })
})

describe('the entries of an include', () => {
  it('are read as files after a key of a path in an entry', () => {
    for (const text of ['include:\n  - project_directory: ./d\n  - other\n', 'include:\n  - env_file: a.env\n  - other\n']) assert.ok(scanCompose(text).files.includes('other'), text)
  })
})

describe('a key in quotes', () => {
  it('ends the words that follow a key of a path, as a key without quotes does', () => {
    const json = '{"services":{"w":{"build":{"context":"./src"},"args":{"A":"holder"}}}}'
    assert.ok(pathsOf(json).includes('./src'))
    assert.equal(pathsOf(json).includes('holder'), false)
    assert.ok(pathsOf('{"build":{"additional_contexts":{"more":"first","other":"second"}}}').includes('second'))
  })
})

describe('a comment in a file of services', () => {
  it('still gives the pieces that look like paths', () => {
    assert.ok(pathsOf('image: i # /etc/keys\n').includes('/etc/keys'))
    assert.ok(pathsOf('# ./a/b\nimage: i\n').includes('./a/b'))
  })
})
