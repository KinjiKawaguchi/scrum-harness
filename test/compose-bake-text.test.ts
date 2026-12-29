import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A project folder with a folder of keys and a hook file inside it, so that a word with no mark of a path names one of them. */
const ROOT = mkdtempSync(join(tmpdir(), 'compose-bake-text-'))
const STORE = join(ROOT, 'scrum')
let counter = 0
function projectWith(files: Readonly<Record<string, string>>): string {
  counter += 1
  const folder = join(ROOT, `app-${counter}`)
  mkdirSync(join(folder, 'agent-keys'), { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(folder, name, '..'), { recursive: true })
    writeFileSync(join(folder, name), text)
  }
  return folder
}
type Scope = { readonly name: string; readonly word: string; readonly guard: (folder: string) => Parameters<typeof selfGuardReason>[2] }
const SCOPES: readonly Scope[] = [
  { name: 'a folder of keys', word: 'agent-keys', guard: (folder) => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(folder, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true }) },
  { name: 'a file of the project', word: 'hook.json', guard: (folder) => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(ROOT, 'other-keys')], launchers: [] }, refusesUnknownTargets: true, project: { root: folder, files: [join(folder, 'hook.json')] } }) },
]
const isRefused = (scope: Scope, files: Readonly<Record<string, string>>, command: string): boolean => {
  const folder = projectWith(files)
  return selfGuardReason({ tool_name: 'Bash', cwd: folder, tool_input: { command } }, paths(STORE), scope.guard(folder)) !== null
}

const BAKE = 'docker buildx bake'
const hcl = (text: string): Readonly<Record<string, string>> => ({ 'docker-bake.hcl': text })
const json = (value: unknown): Readonly<Record<string, string>> => ({ 'docker-bake.json': JSON.stringify(value) })
const variable = (name: string, value: string): string => `variable "${name}" {\n  default = "${value}"\n}\n`
const target = (attributes: string): string => `target "app" {\n${attributes}\n}\n`
type Form = readonly [string, Readonly<Record<string, string>>, string]
/** Each way for a file of builds to make a path by its own text, or for the line to give the text, with the file and the command that reads it. */
const FORMS = (word: string): readonly Form[] => {
  const first = word.slice(0, 3)
  const rest = word.slice(3)
  const chain = (steps: number): string => variable('V0', word) + Array.from({ length: steps }, (_, at) => `variable "V${at + 1}" {\n  default = "\${V${at}}"\n}\n`).join('')
  return [
    ['a default, named alone', hcl(variable('D', word) + target('  context = D')), BAKE],
    ['a default, named in a text', hcl(variable('D', word) + target('  context = "${D}"')), BAKE],
    ['a default, put in the middle of a text', hcl(variable('D', word) + target('  context = "./${D}"')), BAKE],
    ['a default, named by a variable without quotes', hcl(`variable D {\n  default = "${word}"\n}\n` + target('  context = D')), BAKE],
    ['a default, with a comment behind the name', hcl(variable('D', word) + target('  context = D # the folder')), BAKE],
    ['a default, in a file for another file to read', hcl(variable('D', word) + target('  context = D')), `${BAKE} -f docker-bake.hcl`],
    ['a default, in a block on one line', hcl(`variable "D" { default = "${word}" }\ntarget "app" { context = D }\n`), BAKE],
    ['a default, for a file of builds', hcl(variable('D', word) + target('  dockerfile = D')), BAKE],
    ['a default, named in the contexts of a file of builds', hcl(variable('D', word) + target('  contexts = {\n    base = D\n  }')), BAKE],
    ['a default, named in an address of the contexts', hcl(variable('D', word) + target('  contexts = {\n    base = "cwd://${D}"\n  }')), BAKE],
    ['a default, named in the output', hcl(variable('D', word) + target('  output = ["type=local,dest=${D}"]')), BAKE],
    ['a default, named in the address of the output', hcl(variable('D', word) + target('  output = ["oci-layout://${D}"]')), BAKE],
    ['a default, named in the place of a cache', hcl(variable('D', word) + target('  cache-to = ["type=local,dest=${D}"]')), BAKE],
    ['a default, named in the source of a secret', hcl(variable('D', word) + target('  secret = ["id=k,src=${D}"]')), BAKE],
    ['json, a default named in the contexts', json({ variable: { D: { default: word } }, target: { app: { contexts: { base: '${D}' } } } }), BAKE],
    ['json, a default named in the output', json({ variable: { D: { default: word } }, target: { app: { output: ['type=local,dest=${D}'] } } }), BAKE],
    ['a default after a variable with no default', hcl('variable "A" {}\n' + variable('E', word) + target('  context = E')), BAKE],
    ['a default after a variable with a number for a default', hcl('variable "A" {\n  default = 3\n}\n' + variable('E', word) + target('  context = E')), BAKE],
    ['a default after a variable with null for a default', hcl('variable "A" {\n  default = null\n}\n' + variable('E', word) + target('  context = E')), BAKE],
    ['a default after a commented one', hcl(`variable "D" {\n  # default = "sub"\n  default = "${word}"\n}\n` + target('  context = D')), BAKE],
    ['a default after a comment in two forms', hcl(`variable "D" {\n  // default = "sub"\n  /* default = "sub" */\n  default = "${word}"\n}\n` + target('  context = D')), BAKE],
    ['two defaults, one text', hcl(variable('A', first) + variable('B', rest) + target('  context = "${A}${B}"')), BAKE],
    ['two defaults, joined by a call', hcl(variable('A', first) + variable('B', rest) + target('  context = join("", [A, B])')), BAKE],
    ['a default that is another variable', hcl(variable('A', word) + 'variable "B" {\n  default = A\n}\n' + target('  context = B')), BAKE],
    ['a default that is a call of join', hcl(`variable "D" {\n  default = join("", ["${first}", "${rest}"])\n}\n` + target('  context = D')), BAKE],
    ['a default that holds the name of another', hcl(variable('A', word) + variable('B', '${A}') + target('  context = B')), BAKE],
    ['a default that holds the names of two others', hcl(variable('A', first) + variable('B', rest) + variable('C', '${A}${B}') + target('  context = C')), BAKE],
    ['a chain of five steps', hcl(chain(5) + target('  context = V5')), BAKE],
    ['a chain of seven steps', hcl(chain(7) + target('  context = V7')), BAKE],
    ['an attribute at the top of the file', hcl(`dir = "${word}"\n` + target('  context = dir')), BAKE],
    ['an attribute at the top of the file, in a text', hcl(`dir = "${word}"\n` + target('  context = "./${dir}"')), BAKE],
    ['an attribute at the top of the file, a list of texts', hcl(`dirs = ["sub", "${word}"]\n` + target('  context = dirs')), BAKE],
    ['a default after many targets with arguments of their own', hcl(Array.from({ length: 70 }, (_, at) => `target "t${at}" {\n  args = { D = "x" }\n}\n`).join('') + variable('D', word) + target('  context = D')), BAKE],
    ['a key of a matrix', hcl(target(`  matrix = { d = ["sub", "${word}"] }\n  context = d`)), BAKE],
    ['a long list in a matrix', hcl(target(`  matrix = { d = [${Array.from({ length: 100 }, (_, at) => `"folder-${at}"`).join(', ')}, "${word}"] }\n  context = d`)), BAKE],
    ['a Dockerfile in the file, with a quote that nothing closes', hcl(`target "a" {\n  dockerfile-inline = <<EOT\nFROM scratch\nLABEL size=5"\nEOT\n}\n` + variable('D', word) + target('  context = D')), BAKE],
    ['a text with a quote that nothing closes in front', hcl('tags = ["a\n' + variable('D', word) + target('  context = D')), BAKE],
    ['more values than are read', hcl(`dirs = [${Array.from({ length: 70 }, (_, at) => `"folder-${at}"`).join(', ')}]\n` + target('  context = dirs')), BAKE],
    ['a value that is longer than is read', hcl(`dir = "${'x'.repeat(1200)}"\n` + target('  context = dir')), BAKE],
    ['a file named by the line, with another name', { 'build.txt': variable('D', word) + target('  context = D') }, `${BAKE} -f build.txt`],
    ['a call of join over two halves of a word, with no name in the file', hcl(target(`  context = join("", ["${first}", "${rest}"])`)), BAKE],
    ['a call of format over two halves of a word, with no name in the file', hcl(target(`  context = format("%s%s", "${first}", "${rest}")`)), BAKE],
    ['texts put in braces, two halves of a word, with no name in the file', hcl(target(`  context = "\${"${first}"}\${"${rest}"}"`)), BAKE],
    ['more matrices than are read', hcl(Array.from({ length: 65 }, (_, at) => `target "t${at}" {\n  matrix = { d = ["x"] }\n}\n`).join('') + target('  context = "."')), BAKE],
    ['a text that holds the letters of a brace, written out', hcl('tags = ["use $' + '${NAME"]\n' + variable('D', word) + target('  context = D')), BAKE],
    ['a call of join over texts', hcl(target(`  context = join("/", [".", "${word}"])`)), BAKE],
    ['a call of join over texts on several lines', hcl(target(`  context = join(\n    "/",\n    [\n      ".",\n      "${word}",\n    ]\n  )`)), BAKE],
    ['a call of join with a separator that is a step up', hcl(target(`  context = join("/..", ["sub", "${word}"])`)), BAKE],
    ['a call of join in a text', hcl(target(`  context = "\${join("/", [".", "${word}"])}"`)), BAKE],
    ['a call of format over texts', hcl(target(`  context = format("%s/%s", ".", "${word}")`)), BAKE],
    ['a call of join over a default', hcl(variable('D', word) + target('  context = join("/", [".", D])')), BAKE],
    ['a text put in braces', hcl(target(`  context = "\${"${word}"}"`)), BAKE],
    ['a variable of the line, named alone', hcl(variable('D', 'sub') + target('  context = D')), `D=${word} ${BAKE}`],
    ['a variable of the line, named in a text', hcl(variable('D', 'sub') + target('  context = "${D}"')), `D=${word} ${BAKE}`],
    ['a variable of the line, with no default', hcl('variable "D" {}\n' + target('  context = D')), `D=${word} ${BAKE}`],
    ['a variable of the line, joined by a call', hcl(variable('D', 'sub') + target('  context = join("/", [".", D])')), `D=${word} ${BAKE}`],
    ['a variable of the line, exported', hcl(variable('D', 'sub') + target('  context = D')), `export D=${word}; ${BAKE}`],
    ['a variable of the line, in a default of another', hcl(variable('D', 'sub') + variable('E', '${D}') + target('  context = E')), `D=${word} ${BAKE}`],
    ['a default, with a variable on the line that bake is not given', hcl(variable('D', word) + target('  context = D')), `D=sub; ${BAKE}`],
    ['a default, with a variable on the line for another command', hcl(variable('D', word) + target('  context = D')), `D=sub true; ${BAKE}`],
    ['a default that the line replaces', hcl(variable('D', word) + target('  context = D')), `D=sub ${BAKE}`],
    ['json, a default', json({ variable: { D: { default: word } }, target: { app: { context: '${D}' } } }), BAKE],
    ['json, a description in front of a default', json({ variable: { D: { description: 'x', default: word } }, target: { app: { context: '${D}' } } }), BAKE],
    ['json, a list of blocks', json({ variable: { D: [{ default: word }] }, target: { app: { context: '${D}' } } }), BAKE],
    ['json, an attribute at the top', json({ dir: word, target: { app: { context: '${dir}' } } }), BAKE],
    ['a file of builds from the input of the command', {}, `${BAKE} -f - <<'EOF'\n${variable('D', word)}${target('  context = D')}EOF`],
    ['json, a variable of the line', json({ variable: { D: { default: 'sub' } }, target: { app: { context: '${D}' } } }), `D=${word} ${BAKE}`],
  ]
}
/** Forms that name no place of the guarded kind. */
const OTHER = (word: string): readonly Form[] => [
  ['a default that no path uses', hcl(variable('D', word) + target('  context = "sub"')), BAKE],
  ['a default that names a tag', hcl(variable('D', word) + target('  tags = [D]\n  context = "sub"')), BAKE],
  ['a variable with no default after one with a default', hcl(variable('D', word) + 'variable "A" {}\n' + target('  context = A')), BAKE],
  ['a default that is commented out', hcl(`variable "D" {\n  # default = "${word}"\n  default = "sub"\n}\n` + target('  context = D')), BAKE],
  ['a variable of the line that no path uses', hcl(variable('D', 'sub') + target('  context = D')), `E=${word} ${BAKE}`],
  ['a file named as a file of services that holds the text of a file of builds, read by bake', { 'build.yaml': variable('D', word) + target('  context = D') }, `${BAKE} -f build.yaml`],
  ['a file named as a file of services that holds the text of a file of builds, read by bake, in capitals', { 'BUILD.YML': variable('D', word) + target('  context = D') }, `${BAKE} -f BUILD.YML`],
  ['a file named as a file of builds, read by compose', { 'build.hcl': variable('D', word) + target('  context = D') }, 'docker compose -f build.hcl up'],
  ['a file named as a file of builds, read by compose, in capitals', { 'BUILD.JSON': JSON.stringify({ variable: { D: { default: word } }, target: { app: { context: '${D}' } } }) }, 'docker compose -f BUILD.JSON up'],
  ['the input of a compose command that holds the text of a file of builds', {}, `docker compose -f - up <<'EOF'\n${variable('D', word)}${target('  context = D')}EOF`],
  ['a call of join over other texts', hcl(target('  context = join("/", ["sub", "two"])')), BAKE],
  ['json, a default that no path uses', json({ variable: { D: { default: word } }, target: { app: { context: 'sub' } } }), BAKE],
  ['a file of services, a name in a list', { 'compose.yaml': 'services:\n  app:\n    environment: [DIR]\n' }, `DIR=${word} docker compose up`],
  ['a file of services, a name in a list, exported', { 'compose.yaml': 'services:\n  app:\n    environment: [DIR]\n' }, `export DIR=${word}; docker compose up`],
  ['a file of services with a script, a name in a list', { 'compose.yaml': 'services:\n  app:\n    command: |\n      A=1\n    environment: [DIR]\n' }, `export DIR=${word}; docker compose up`],
  ['a file of services with a script, read by bake', { 'compose.yaml': 'services:\n  app:\n    command: |\n      A=1\n    environment: [DIR]\n' }, `DIR=${word} ${BAKE} -f compose.yaml`],
]

describe('the paths that a file of builds makes by its own text', () => {
  for (const scope of SCOPES) {
    it(`are judged, however the text and the line give the values: ${scope.name}`, () => {
      for (const [form, files, command] of FORMS(scope.word)) assert.ok(isRefused(scope, files, command), form)
    })
    it(`are not judged for a value that no path takes: ${scope.name}`, () => {
      for (const [form, files, command] of OTHER(scope.word)) assert.equal(isRefused(scope, files, command), false, form)
    })
  }
  it('are refused, in a short time, where a default names itself so often that the text grows too much', () => {
    const names = Array.from({ length: 12 }, () => '${A}').join('')
    const files = hcl(`variable "A" {\n  default = "${names}"\n}\n` + target('  context = A'))
    for (const scope of SCOPES) {
      const began = Date.now()
      assert.ok(isRefused(scope, files, BAKE), scope.name)
      assert.ok(Date.now() - began < 3000, scope.name)
    }
  })
})
