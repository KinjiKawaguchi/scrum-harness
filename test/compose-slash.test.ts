import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const ROOT = mkdtempSync(join(tmpdir(), 'compose-slash-'))
const PROJECT = join(ROOT, 'app')
mkdirSync(PROJECT)
const KEYS = join(ROOT, 'holder', 'keys')

const BAKE = 'docker buildx bake -f a.hcl'
const COMPOSE = 'docker compose up'
type Row = readonly [string, string]
const target = (attributes: string): Row => [BAKE, `target "app" {\n  ${attributes}\n}\n`]
const service = (attributes: string): Row => [COMPOSE, `services:\n  app:\n    ${attributes}\n`]

const isRefused = ([command, text]: Row): boolean => {
  writeFileSync(join(PROJECT, command === BAKE ? 'a.hcl' : 'compose.yaml'), text)
  return selfGuardReason({ tool_name: 'Bash', cwd: PROJECT, tool_input: { command } }, paths(join(ROOT, 'store')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true }) !== null
}

/** Files in which a slash alone names no folder that is read. */
const APART: readonly Row[] = [
  target('context = "."\n  tags = ["app:${replace(BRANCH, "/", "-")}"]'),
  target('context = "."\n  tags = [join("/", ["acme", "app"])]'),
  target('context = join("/", ["services", "web"])'),
  target('context = "."\n  args = { NAME = element(split("/", REPOSITORY), 0) }'),
  target('context = "."\n  labels = { route = "/" }'),
  service('build: .\n    command: ["find", "/", "-name", "x"]'),
  service('build: .\n    environment: { ROOT_PATH: "/" }'),
  service('build: ../holder&co'),
  service('build:\n      context: .\n      additional_contexts: { a: !b}\n    command: ["ls", "/"]'),
  service('build:\n      context: .\n      additional_contexts: [ &b]\n    command: ["ls", "/"]'),
  service('build:\n      context: .\n      additional_contexts: { a: &b}\n    command: ["ls", "/"]'),
]
/** Files in which it names the root folder, which holds the keys. */
const ROOT_FOLDER: readonly Row[] = [
  target('context = "/"'),
  target('cache-from = ["type=local,src=/"]'),
  target('secret = ["id=a,src=/"]'),
  target('context = "${"/"}"'),
  target('context = "${~ "/" ~}"'),
  service('build: /'),
  service('build: &a /'),
  service('build: { context: !!str / }'),
  service('build: !<tag:yaml.org,2002:str> /'),
  service('build: !<tag:yaml.org,2002:%73tr> /'),
  service('build: &a=b /'),
  service('build: { context: !a(b) / }'),
  service('build: { "context":&a=b / }'),
  service(`build: !<tag:acme.example,2002:${'a'.repeat(300)}> /`),
  service("command: |\n      'x\n    build: &a # b\n      /"),
  service('x-a: { title: "a # b", build: &a=b / }'),
  service('x-a: { title: "a !", note: "b # c", build: &a / }'),
  service("command: |\n      'x\n    x-a: { title: \"a !\", note: \"b # c\", build: &a=b / }"),
  service("command: |\n      'x\n    x-a: { note: \"b # c\", build: !a'b / }"),
  service("x-b: \"a !\"\n    command: |\n      'x\n    x-a: { note: \"b # c\", build: &a=b / }"),
  service('build: !a[b] /'),
  service('build: { context: !a,b / }'),
  service('x-a: { title: &a,build: !a(b) / }'),
  service('build:\n      context: &a !!str "/"'),
  service('build:\n      context: >+\n        /'),
  service('build:\n      context: |2-\n          /'),
  service('build:\n      context: |-2\n          /'),
  service('build: { context: / }'),
  service('build:\n      context: .\n      additional_contexts:\n        b: sub\n        a: /'),
  service('build:\n      context: .\n      additional_contexts:\n        - b=sub\n        - a=/'),
  service('volumes: ["/:/x"]'),
  service('volumes:\n      - type: bind\n        source: /\n        target: /x'),
  service('volumes:\n      - type: bind\n        source: &a /\n        target: /x'),
]

describe('a slash alone in a file that a compose or a bake command reads', () => {
  it('is no folder where it is a word of another key, or what a call joins or splits by', () => {
    for (const row of APART) assert.equal(isRefused(row), false, row[1])
  })
  it('is the root folder where the program reads it as a path', () => {
    for (const row of ROOT_FOLDER) assert.equal(isRefused(row), true, row[1])
  })
})
