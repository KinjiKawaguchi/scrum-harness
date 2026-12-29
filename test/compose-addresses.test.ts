import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { MOST_FOLDERS_LOOKED_AT } from '../src/hooks/link-unclear.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A project folder with a folder of keys and a hook file inside it, so that a word with no mark of a path names one of them. */
const ROOT = mkdtempSync(join(tmpdir(), 'compose-addresses-'))
const STORE = join(ROOT, 'scrum')
/** Every test of this file runs with an empty home folder, so that what the guard reads of the home folder does not depend on the machine. */
const EMPTY_HOME = join(ROOT, 'empty-home')
mkdirSync(EMPTY_HOME)
process.env.HOME = EMPTY_HOME
let counter = 0
function projectWith(files: Readonly<Record<string, string>>, name?: string): string {
  counter += 1
  const folder = join(ROOT, name === undefined ? `app-${counter}` : `${name}-${counter}`)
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
const isRefused = (scope: Scope, files: Readonly<Record<string, string>>, command: string | ((folder: string) => string), folderName?: string): boolean => {
  const folder = projectWith(files, folderName)
  return selfGuardReason({ tool_name: 'Bash', cwd: folder, tool_input: { command: typeof command === 'string' ? command : command(folder) } }, paths(STORE), scope.guard(folder)) !== null
}

const BAKE = 'docker buildx bake'
const hcl = (text: string): Readonly<Record<string, string>> => ({ 'docker-bake.hcl': text })
const target = (attributes: string): string => `target "app" {\n${attributes}\n}\n`
/** A scope with the folder of keys that a function of the project folder gives. */
const inFolder = (keys: (folder: string) => string): Scope => ({ name: 'a folder of keys', word: 'zz-keys', guard: (folder) => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [keys(folder)], launchers: [] }, refusesUnknownTargets: true }) })
/** Each way for a file of builds, or the line, to name a place of this machine by an address with a scheme or by an attribute: the file, and the command that reads it. */
const FORMS = (word: string): readonly (readonly [string, Readonly<Record<string, string>>, string])[] => [
  ['hcl context, cwd', { 'docker-bake.hcl': `target "app" {\n  context = "cwd://${word}"\n}\n` }, BAKE],
  ['hcl contexts, cwd', { 'docker-bake.hcl': `target "app" {\n  contexts = {\n    base = "cwd://${word}"\n  }\n}\n` }, BAKE],
  ['hcl contexts, oci-layout', { 'docker-bake.hcl': `target "app" {\n  contexts = {\n    base = "oci-layout://${word}"\n  }\n}\n` }, BAKE],
  ['hcl contexts, oci-layout with a tag and a digest', { 'docker-bake.hcl': `target "app" {\n  contexts = {\n    base = "oci-layout://${word}:latest@sha256:abc"\n  }\n}\n` }, BAKE],
  ['hcl contexts, file', { 'docker-bake.hcl': `target "app" {\n  contexts = {\n    base = "file://${word}"\n  }\n}\n` }, BAKE],
  ['hcl contexts, a scheme in capitals', { 'docker-bake.hcl': `target "app" {\n  contexts = {\n    base = "CWD://${word}"\n  }\n}\n` }, BAKE],
  ['hcl contexts, a path', { 'docker-bake.hcl': `target "app" {\n  contexts = {\n    base = "${word}"\n  }\n}\n` }, BAKE],
  ['hcl output, oci-layout', { 'docker-bake.hcl': `target "app" {\n  output = ["oci-layout://${word}"]\n}\n` }, BAKE],
  ['hcl output, a destination', { 'docker-bake.hcl': `target "app" {\n  output = ["type=local,dest=${word}"]\n}\n` }, BAKE],
  ['hcl cache-to, a destination', { 'docker-bake.hcl': `target "app" {\n  cache-to = ["type=local,dest=${word}"]\n}\n` }, BAKE],
  ['hcl cache-from, a source', { 'docker-bake.hcl': `target "app" {\n  cache-from = ["type=local,src=${word}"]\n}\n` }, BAKE],
  ['hcl secret, a source', { 'docker-bake.hcl': `target "app" {\n  secret = ["id=k,src=${word}"]\n}\n` }, BAKE],
  ['json contexts, cwd', { 'docker-bake.json': `{"target":{"app":{"contexts":{"base":"cwd://${word}"}}}}` }, BAKE],
  ['json contexts, cwd with its slashes escaped', { 'docker-bake.json': `{"target":{"app":{"contexts":{"base":"cwd:\\/\\/${word}"}}}}` }, BAKE],
  ['json output, oci-layout', { 'docker-bake.json': `{"target":{"app":{"output":["oci-layout://${word}"]}}}` }, BAKE],
  ['a file named with cwd://', { 'other.hcl': `target "app" {\n  context = "${word}"\n}\n` }, `${BAKE} -f cwd://other.hcl`],
  ['a file named with cwd:// and the short option', { 'other.hcl': `target "app" {\n  context = "${word}"\n}\n` }, `${BAKE} -fcwd://other.hcl`],
  ['a file named with cwd:// and the long option', { 'other.hcl': `target "app" {\n  context = "${word}"\n}\n` }, `${BAKE} --file=cwd://other.hcl`],
  ['a file named by a variable, with cwd://', { 'other.hcl': `target "app" {\n  context = "${word}"\n}\n` }, `BUILDX_BAKE_FILE=cwd://other.hcl ${BAKE}`],
  ['a file named with cwd:// in capitals', { 'other.hcl': `target "app" {\n  context = "${word}"\n}\n` }, `${BAKE} -f CWD://other.hcl`],
  ['two files named by a variable, with cwd://', { 'a.hcl': 'target "a" {\n  context = "."\n}\n', 'b.hcl': `target "b" {\n  context = "${word}"\n}\n` }, `BUILDX_BAKE_FILE=cwd://a.hcl:cwd://b.hcl ${BAKE}`],
  ['hcl context, a path that holds an @', { 'docker-bake.hcl': `target "app" {\n  context = "cwd://a@b/../${word}"\n}\n` }, BAKE],
  ['hcl output, a digest with no tag', { 'docker-bake.hcl': `target "app" {\n  output = ["oci-layout://${word}@sha256:abc"]\n}\n` }, BAKE],
  ['hcl contexts, a digest with no tag', { 'docker-bake.hcl': `target "app" {\n  contexts = {\n    base = "oci-layout://${word}@sha256:abc"\n  }\n}\n` }, BAKE],
  ['json output, an object', { 'docker-bake.json': `{"target":{"app":{"output":[{"type": "local", "dest": "${word}"}]}}}` }, BAKE],
  ['json cache-to, an object', { 'docker-bake.json': `{"target":{"app":{"cache-to":[{"type": "local", "dest": "${word}"}]}}}` }, BAKE],
  ['hcl output, an object with a colon', { 'docker-bake.hcl': `target "app" {\n  output = [{ type : "local", dest : "${word}" }]\n}\n` }, BAKE],
  ['hcl output, an object with an equal sign', { 'docker-bake.hcl': `target "app" {\n  output = [{ type = "local", dest = "${word}" }]\n}\n` }, BAKE],
  ['--set that adds to an output', {}, `${BAKE} --set app.output+=type=local,dest=${word}`],
  ['--set that adds a folder to an output', {}, `${BAKE} --set app.output+=${word}`],
  ['--set that adds to a cache-to', {}, `${BAKE} --set app.cache-to+=type=local,dest=${word}`],
  ['--set that adds to a cache-from', {}, `${BAKE} --set app.cache-from+=type=local,src=${word}`],
  ['--set that adds to a secret', {}, `${BAKE} --set app.secret+=id=k,src=${word}`],
  ['--set that adds to the secrets', {}, `${BAKE} --set app.secrets+=id=k,src=${word}`],
  ['--set that adds to a context', {}, `${BAKE} --set app.contexts.base+=${word}`],
  ['--set of an output, a digest with no tag', {}, `${BAKE} --set app.output=oci-layout://${word}@sha256:abc`],
  ['a default of a file of services that the file of settings replaces', { 'compose.yaml': `services:\n  app:\n    build: \${X:-./${word}}\n`, '.env': 'X=ok\n' }, `${BAKE} -f compose.yaml`],
  ['a path of the file of settings, for compose', { 'compose.yaml': 'services:\n  app:\n    build: ${X}\n', '.env': `X=${word}\n` }, 'docker compose up'],
  ['--set of a context, cwd', {}, `${BAKE} --set app.context=cwd://${word}`],
  ['--set of a named context, oci-layout', {}, `${BAKE} --set app.contexts.base=oci-layout://${word}`],
  ['--set of an output, oci-layout', {}, `${BAKE} --set app.output=oci-layout://${word}`],
  ['--set of an output, a destination', {}, `${BAKE} --set app.output=type=local,dest=${word}`],
  ['a file of settings beside a file of services that bake reads', { 'compose.yaml': 'services:\n  app:\n    build: ${SRC}\n', '.env': `SRC=${word}\n` }, `${BAKE} -f compose.yaml`],
  ['a variable of the line over a file of settings', { 'compose.yaml': 'services:\n  app:\n    build: ${SRC}\n', '.env': 'SRC=sub\n' }, `SRC=${word} ${BAKE} -f compose.yaml`],
  ['a file of settings in the folder the command runs in, for a file of services found by name', { 'docker-compose.yml': 'services:\n  app:\n    build:\n      context: ${SRC}\n', '.env': `SRC=${word}\n` }, BAKE],
]
/** Addresses of other places: what they name is not on this machine, so the word in them is no path. */
const REMOTE = (word: string): readonly (readonly [string, Readonly<Record<string, string>>, string])[] => [
  ['hcl contexts, an image', { 'docker-bake.hcl': `target "app" {\n  contexts = {\n    base = "docker-image://${word}"\n  }\n}\n` }, BAKE],
  ['hcl contexts, a target', { 'docker-bake.hcl': `target "app" {\n  contexts = {\n    base = "target:${word}"\n  }\n}\n` }, BAKE],
  ['hcl context, a repository', { 'docker-bake.hcl': `target "app" {\n  context = "https://example.test/${word}.git#main"\n}\n` }, BAKE],
  ['--set of a context, an image', {}, `${BAKE} --set app.contexts.base=docker-image://${word}`],
]

/** Files of services that name nothing guarded, with a file of settings that gives the names they use. */
const EVERYDAY: readonly (readonly [string, Readonly<Record<string, string>>, string])[] = [
  ['a name below the home folder, given by the file of settings', { 'compose.yaml': 'services:\n  app:\n    volumes:\n      - ${HOME}/${NAME}:/data\n', '.env': 'NAME=proj\n' }, 'docker compose up'],
  ['a name below a tilde, given by the file of settings', { 'compose.yaml': 'services:\n  app:\n    volumes:\n      - ~/${NAME}:/data\n', '.env': 'NAME=proj\n' }, 'docker compose up'],
]

describe('the places of this machine that a file of builds names', () => {
  for (const scope of SCOPES) {
    it(`are judged for every address with a scheme and every attribute that names one: ${scope.name}`, () => {
      for (const [form, files, command] of FORMS(scope.word)) assert.ok(isRefused(scope, files, command), form)
    })
    it(`are not judged for an address of another place: ${scope.name}`, () => {
      for (const [form, files, command] of REMOTE(scope.word)) assert.equal(isRefused(scope, files, command), false, form)
    })
  }
  it('are not refused for a file of services that a file of settings gives its names', () => {
    const home: Scope = { name: 'a folder of keys in the home folder', word: 'zz-keys', guard: () => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(homedir(), 'zz-keys')], launchers: [] }, refusesUnknownTargets: true }) }
    for (const [form, files, command] of EVERYDAY) assert.equal(isRefused(home, files, command), false, form)
  })
  it('are refused for a variable of the session that a default or a file of settings would replace', () => {
    const home: Scope = { name: 'a folder of keys in the home folder', word: 'zz-keys', guard: () => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(homedir(), 'zz-keys')], launchers: [] }, refusesUnknownTargets: true }) }
    const withDefault = { 'compose.yaml': 'services:\n  app:\n    build: ${HOME:-/x}/zz-keys\n' }
    for (const command of ['docker compose up', `${BAKE} -f compose.yaml`]) assert.ok(isRefused(home, withDefault, command), command)
    const temporary = inFolder(() => join((process.env.TMPDIR ?? tmpdir()).replace(/\/$/, ''), 'zz-keys'))
    assert.ok(isRefused(temporary, { 'compose.yaml': 'services:\n  app:\n    build: ${TMPDIR:-/x}/zz-keys\n' }, 'docker compose up'), 'TMPDIR')
    const here = inFolder((folder) => join(folder, 'zz-keys'))
    assert.ok(isRefused(here, { 'compose.yaml': 'services:\n  app:\n    build: ${PWD:-/x}/zz-keys\n' }, 'docker compose up'), 'PWD')
  })
  it('are refused where a file of settings gives a variable of the session another value', () => {
    const home: Scope = { name: 'a folder of keys in the home folder', word: 'zz-keys', guard: () => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(homedir(), 'zz-keys')], launchers: [] }, refusesUnknownTargets: true }) }
    const files = { 'compose.yaml': 'services:\n  app:\n    build: ${HOME}/zz-keys\n', '.env': 'HOME=/elsewhere\n' }
    for (const command of ['docker compose up', `${BAKE} -f compose.yaml`]) assert.ok(isRefused(home, files, command), command)
  })
  it('are refused for a variable of the session that a file of settings gives a value that leads into a folder of keys', () => {
    const elsewhere = inFolder(() => join(ROOT, 'elsewhere', 'zz-keys'))
    const files = { 'compose.yaml': 'services:\n  app:\n    build: ${HOME}/zz-keys\n', '.env': `HOME=${join(ROOT, 'elsewhere')}\n` }
    assert.ok(isRefused(elsewhere, files, 'docker compose up'))
  })
  it('are refused for the default of a variable that the session holds nothing of, where the default is a folder of keys', () => {
    const atRoot = inFolder(() => '/zz-keys902')
    assert.ok(isRefused(atRoot, hcl(target('  context = "${HOME:-/zz-keys902}"')), BAKE))
    assert.ok(isRefused(atRoot, { 'compose.yaml': 'services:\n  app:\n    build: ${HOME:-/zz-keys902}\n' }, 'docker compose up'))
  })
  it('are judged for the values of the variables that the guard knows, whatever characters they hold', () => {
    const realHome = process.env.HOME
    process.env.HOME = join(ROOT, 'home 902')
    try {
      const spaced = inFolder(() => join(homedir(), 'zz-keys'))
      for (const command of ['docker compose up', `${BAKE} -f compose.yaml`]) assert.ok(isRefused(spaced, { 'compose.yaml': 'services:\n  app:\n    build: ${HOME}/zz-keys\n' }, command), `home ${command}`)
      assert.ok(isRefused(spaced, hcl(target('  context = "${HOME}/zz-keys"')), BAKE), 'home hcl')
    } finally {
      if (realHome === undefined) delete process.env.HOME
      else process.env.HOME = realHome
    }
    const realTemporary = process.env.TMPDIR
    process.env.TMPDIR = join(ROOT, 'tmp 902')
    try {
      const temporary = inFolder(() => join(ROOT, 'tmp 902', 'zz-keys'))
      for (const command of ['docker compose up', `${BAKE} -f compose.yaml`]) assert.ok(isRefused(temporary, { 'compose.yaml': 'services:\n  app:\n    build: ${TMPDIR}/zz-keys\n' }, command), `tmp ${command}`)
    } finally {
      if (realTemporary === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = realTemporary
    }
    const here = inFolder((folder) => join(folder, 'zz-keys'))
    for (const command of ['docker compose up', `${BAKE} -f compose.yaml`]) assert.ok(isRefused(here, { 'compose.yaml': 'services:\n  app:\n    build: ${PWD}/zz-keys\n' }, command, 'my app'), `pwd ${command}`)
    assert.ok(isRefused(here, hcl(target('  context = "${PWD}/zz-keys"')), BAKE, 'my app'), 'pwd hcl')
  })
  it('are judged with the variables of the line weighing more than those that the guard knows', () => {
    const here = inFolder((folder) => join(folder, 'zz-keys'))
    const files = { 'compose.yaml': 'services:\n  app:\n    build: ${HOME}/zz-keys\n' }
    for (const kind of ['docker compose up', `${BAKE} -f compose.yaml`]) assert.ok(isRefused(here, files, (folder) => `HOME=${folder} ${kind}`), kind)
  })
  it('are not judged with the value that the guard knows of a variable where the line sets it', () => {
    const home = inFolder(() => join(homedir(), 'zz-keys'))
    const files = { 'compose.yaml': 'services:\n  app:\n    build: ${HOME}/zz-keys\n' }
    for (const command of ['docker compose up', `${BAKE} -f compose.yaml`]) assert.equal(isRefused(home, files, `HOME=/x ${command}`), false, command)
  })
  it('are judged for the variables that a file of settings gives from those that the guard knows', () => {
    const home = inFolder(() => join(homedir(), 'zz-keys'))
    const settings = { 'compose.yaml': 'services:\n  app:\n    build: ${X}/zz-keys\n', '.env': 'HOME=/x\nX=${HOME}\n' }
    assert.ok(isRefused(home, settings, 'docker compose up'))
    const withDefault = { ...settings, '.env': 'X=${HOME:-/x}\n' }
    assert.ok(isRefused(home, withDefault, 'docker compose up'))
  })
  it('are judged for the default of a variable that the session may hold none of', () => {
    const [folderOfKeys] = SCOPES as readonly [Scope]
    for (const name of ['HOME', 'TMPDIR', 'PWD']) {
      const files = { 'compose.yaml': `services:\n  app:\n    build: \${${name}:-agent-keys}\n` }
      for (const command of ['docker compose up', `${BAKE} -f compose.yaml`]) assert.ok(isRefused(folderOfKeys, files, command), `${name} ${command}`)
    }
    const settings = { 'compose.yaml': 'services:\n  app:\n    build: ${X}\n', '.env': 'X=${HOME:-agent-keys}\n' }
    assert.ok(isRefused(folderOfKeys, settings, 'docker compose up'))
  })
  it('are not refused for a default of a variable that the session may hold none of, where it names nothing guarded', () => {
    const home = inFolder(() => join(homedir(), 'zz-keys'))
    const files = { 'compose.yaml': 'services:\n  app:\n    build: ${HOME:-/x}/${NAME:-proj}\n' }
    for (const command of ['docker compose up', `${BAKE} -f compose.yaml`]) assert.equal(isRefused(home, files, command), false, command)
  })
  it('are put in only at the start of a path', () => {
    // What stands in front of the name is as long as the name: a reading that puts the value there cuts just that off.
    const home = inFolder(() => join(homedir(), 'zz-keys'))
    assert.equal(isRefused(home, { 'compose.yaml': 'services:\n  app:\n    build: ./abc/zz-keys/$HOME\n' }, 'docker compose up'), false)
  })
  it('are judged for a file that a known variable names', () => {
    const realHome = process.env.HOME
    const home = join(ROOT, 'home 902')
    process.env.HOME = home
    try {
      mkdirSync(home, { recursive: true })
      writeFileSync(join(home, 'inc.yaml'), 'services:\n  app:\n    build: ${HOME}/zz-keys\n')
      const included = inFolder(() => join(homedir(), 'zz-keys'))
      assert.ok(isRefused(included, { 'compose.yaml': 'include:\n  - ${HOME}/inc.yaml\n' }, 'docker compose up'))
    } finally {
      if (realHome === undefined) delete process.env.HOME
      else process.env.HOME = realHome
    }
  })
  it('are judged for a file that the variable of the folder for temporary files names', () => {
    const realTemporary = process.env.TMPDIR
    const folder = join(ROOT, 'tmp of an include')
    process.env.TMPDIR = folder
    try {
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'inc.yaml'), 'services:\n  app:\n    build: ./zz-keys\n')
      const included = inFolder(() => join(folder, 'zz-keys'))
      assert.ok(isRefused(included, { 'compose.yaml': 'include:\n  - ${TMPDIR}/inc.yaml\n' }, 'docker compose up'))
      assert.equal(isRefused(included, { 'compose.yaml': 'include:\n  - ${UNKNOWN}/inc.yaml\n' }, 'docker compose up'), false)
    } finally {
      if (realTemporary === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = realTemporary
    }
  })
  it('are judged with the variable of the line weighing more than the file of settings that bake reads', () => {
    const files = { 'compose.yaml': 'services:\n  app:\n    build: ${X}\n', '.env': 'X=agent-keys\n' }
    for (const scope of SCOPES) assert.equal(isRefused(scope, { ...files, '.env': `X=${scope.word}\n` }, `X=sub ${BAKE} -f compose.yaml`), false, scope.name)
  })
  it('are judged for the variables of the file of settings that bake reads, with those that the guard knows put in', () => {
    const home = inFolder(() => join(homedir(), 'zz-keys'))
    const settings = { 'compose.yaml': 'services:\n  app:\n    build: ${X}/zz-keys\n', '.env': 'HOME=/x\nX=${HOME}\n' }
    assert.ok(isRefused(home, settings, `${BAKE} -f compose.yaml`))
  })
  it('are not read from a file of settings for a pod', () => {
    const home = inFolder(() => join(homedir(), 'zz-keys'))
    const pod = { 'pod.yaml': 'spec:\n  volumes:\n    - hostPath:\n        path: ${X}\n', '.env': `X=${join(homedir(), 'zz-keys')}\n` }
    assert.equal(isRefused(home, pod, 'podman kube play pod.yaml'), false)
  })
  it('are judged for the default of a variable in the file of a pod', () => {
    const [folderOfKeys] = SCOPES as readonly [Scope]
    const pod = { 'pod.yaml': 'spec:\n  volumes:\n    - hostPath:\n        path: ${HOME:-agent-keys}\n' }
    assert.ok(isRefused(folderOfKeys, pod, 'podman kube play pod.yaml'))
  })
  it('are judged by the name of the home folder too, where that folder holds more folders than are looked at', () => {
    const realHome = process.env.HOME
    const home = join(ROOT, 'full-home')
    process.env.HOME = home
    try {
      for (let at = 0; at <= MOST_FOLDERS_LOOKED_AT; at += 1) mkdirSync(join(home, `d${at}`), { recursive: true })
      const [folderOfKeys] = SCOPES as readonly [Scope]
      assert.ok(isRefused(folderOfKeys, { 'compose.yaml': 'services:\n  app:\n    volumes:\n      - $HOME:/x\n' }, 'docker compose up'))
    } finally {
      if (realHome === undefined) delete process.env.HOME
      else process.env.HOME = realHome
    }
  })
  it('are not judged for what stands below a map of contexts and is no entry of it', () => {
    const call = '  tags = ["a:${replace(B, "/", "-")}"]'
    for (const scope of SCOPES) {
      assert.equal(isRefused(scope, hcl(target(`  contexts = { a = "sub" }\n${call}`)), BAKE), false, `${scope.name} one line`)
      assert.equal(isRefused(scope, hcl(target(`  contexts = {\n    a = "sub"\n  }\n${call}`)), BAKE), false, `${scope.name} several lines`)
    }
  })
  it('are judged for every entry of a map of contexts, and of a map of paths that has a mark in front of it', () => {
    for (const scope of SCOPES) {
      assert.ok(isRefused(scope, hcl(target('  contexts = { a = "sub", b = "/" }')), BAKE), `${scope.name} hcl`)
      assert.ok(isRefused(scope, hcl(target('  contexts = merge({ a = "sub" }, { b = "/" })')), BAKE), `${scope.name} call`)
      assert.ok(isRefused(scope, { 'compose.yaml': 'services:\n  app:\n    build:\n      context: .\n      additional_contexts: &m\n        a: /\n' }, 'docker compose up'), `${scope.name} yaml`)
    }
  })
  it('are refused where the file of settings that bake reads cannot be read', () => {
    for (const scope of SCOPES) assert.ok(isRefused(scope, { 'docker-bake.hcl': 'target "app" {\n  context = "sub"\n}\n', '.env/x': '' }, BAKE), scope.name)
  })
  it('are not found where the file of builds names none', () => {
    for (const scope of SCOPES) assert.equal(isRefused(scope, { 'docker-bake.hcl': 'target "app" {\n  context = "sub"\n  output = ["type=docker"]\n}\n', '.env': 'A=b\n' }, BAKE), false, scope.name)
  })
})
