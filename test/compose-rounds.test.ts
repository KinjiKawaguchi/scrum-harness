import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { composeReason, type Reader } from '../src/hooks/compose-files.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'

const FOLDER = '/work/app'
const FILES: Readonly<Record<string, string>> = {
  [`${FOLDER}/plain.yaml`]: 'services:\n  app:\n    build: sub\n',
  [`${FOLDER}/v.yaml`]: 'services:\n  app:\n    build: ${SRC}\n',
}

/** How many times the files are read to judge a line, and what the judging said. */
function judged(line: string): { readonly reads: number; readonly reason: string | null } {
  let reads = 0
  const read: Reader = (path) => {
    reads += 1
    return FILES[path] === undefined ? 'missing' : { text: FILES[path] as string }
  }
  const commands = simpleCommands(line)
  const reason = composeReason(commands, new Map(commands.map((command) => [command, [FOLDER]])), () => null, read, line)
  return { reads, reason }
}

describe('the judging that is made again where a file uses variables that were left out', () => {
  const BASE = judged('docker compose -f plain.yaml up').reads
  it('reads the files once where the line leaves no variable out, though a file names a variable', () => {
    assert.ok(BASE > 0)
    assert.equal(judged('docker compose -f v.yaml up').reads, BASE)
  })
  it('reads the files once where a variable that no file uses has one value that is exported', () => {
    assert.equal(judged('export X=1; docker compose -f v.yaml up').reads, BASE)
    assert.equal(judged('export X=1; export Y=2; docker compose -f v.yaml up').reads, BASE)
  })
  it('reads the files again where a variable that no file uses has a value that may stay in the shell', () => {
    assert.ok(judged('X=1; docker compose -f v.yaml up').reads > BASE)
  })
  for (const prefix of ['COMPOSE_', 'DOCKER_', 'BUILDX_', 'BUILDKIT_', 'PODMAN_']) {
    it(`weighs a variable of the programs in all its states at once: ${prefix}`, () => {
      const none = judged('docker compose -f v.yaml up').reads
      const one = judged(`${prefix}X=1; docker compose -f v.yaml up`).reads
      const two = judged(`${prefix}X=1; ${prefix}Y=2; docker compose -f v.yaml up`).reads
      assert.ok(one > none)
      assert.equal(two - none, 3 * (one - none))
    })
  }
  it('reads the files again where a variable that a file uses may stand in more ways', () => {
    assert.ok(judged('true && export SRC=a; docker compose -f v.yaml up').reads > BASE)
  })
  it('reads the files twice for an assignment that is certain and stays in the shell, and no more where an echo comes between', () => {
    assert.equal(judged('true && SRC=sub; echo $SRC; docker compose -f v.yaml up').reads, 2 * BASE)
    assert.equal(judged('SRC=sub true; echo $SRC; docker compose -f v.yaml up').reads, 2 * BASE)
  })
  it('reads the files once where a removed variable is left with no value in any way of running the line', () => {
    assert.equal(judged('unset SRC; docker compose -f v.yaml up').reads, BASE)
    assert.equal(judged('export A=1; unset A; docker compose -f v.yaml up').reads, BASE)
  })
  it('judges the variables of a text that the line gives a command in a here-string', () => {
    // Such a text is no file, so fewer are read than for one that `-f` names.
    const BASE = judged("docker compose -f - up <<< '{services: {app: {build: sub}}}'").reads
    assert.ok(BASE > 0)
    assert.equal(judged("export SRC=sub; true && export SRC=sub2; docker compose -f - up <<< '{services: {app: {build: ${SRC}}}}'").reads, 3 * BASE)
    assert.equal(judged("export SRC=sub; docker compose -f - up <<< '{services: {app: {build: ${SRC}}}}'").reads, 2 * BASE)
  })
  it('reads the files as for one written-out variable where a word holds a variable in braces that stands beside a keyword or a redirection', () => {
    assert.equal(judged('export SRC=sub; export SRC=sub2; echo x${A}if; docker compose -f v.yaml up').reads, 4 * BASE)
    assert.equal(judged('export SRC=sub; export SRC=sub2; echo >${A}&1; docker compose -f v.yaml up').reads, 4 * BASE)
  })
})

describe('the names that a file takes', () => {
  /** Whether a line is refused for a file that builds the folder `kept`, where the line gives `SRC` that value and one more. */
  const isKeptFound = (name: string, text: string, line: string, others: Readonly<Record<string, string>> = {}): boolean => {
    const commands = simpleCommands(line)
    const files: Readonly<Record<string, string>> = { ...others, [name]: text }
    const read: Reader = (path) => {
      const found = files[path.slice(FOLDER.length + 1)]
      return found === undefined ? 'missing' : { text: found }
    }
    return composeReason(commands, new Map(commands.map((command) => [command, [FOLDER]])), (lines) => (lines.includes('kept') ? 'kept' : null), read, line) === 'kept'
  }
  const VALUES = ['export SRC=kept; false && export SRC=sub', 'export SRC=sub; true && export SRC=kept']
  const BUILDS: readonly (readonly [string, string])[] = [
    ['a name behind its sign', '${SRC}'], ['a sign that is written as an escape', '\\x24{SRC}'], ['a long escape', '\\u0024SRC'], ['a letter that is written as an escape', '${\\x53RC}'],
    ['a name that goes on in the next line', '${S\\\nRC}'], ['a name that goes on behind the blanks of the next line', '${S\\\n      RC}'],
  ]
  for (const [what, written] of BUILDS) {
    const text = `services:\n  app:\n    build: "${written}"\n`
    it(`are weighed in all their states: ${what}`, () => {
      for (const front of VALUES) {
        assert.ok(isKeptFound('a.yaml', text, `${front}; docker compose -f a.yaml up`), front)
        assert.ok(isKeptFound('a.yaml', text, `${front}; docker compose -f - up <<'E'\n${text}E`), front)
      }
    })
  }
  it('are weighed as they stand at the end of the line: a file of settings that the line writes', () => {
    const others = { 'a.yaml': 'services:\n  app:\n    build: sub\n' }
    const written = "echo 'build: ./ke${S:-x}' > .env; docker compose -f a.yaml up"
    assert.equal(isKeptFound('.env', '', written, others), false)
    assert.ok(isKeptFound('.env', '', `${written}; export S=pt`, others))
  })
  it('are weighed in all their states: a file that is read only where it can be', () => {
    const pointing = 'services:\n  app:\n    image: i\nsecrets:\n  k:\n    file: other.cfg\n'
    const others = { 'other.cfg': 'services:\n  app:\n    build: "${SRC}"\n' }
    for (const front of VALUES) assert.ok(isKeptFound('a.yaml', pointing, `${front}; docker compose -f a.yaml up`, others), front)
  })
  it('are weighed in all their states: a bare name in a file of builds', () => {
    const text = 'variable "SRC" { default = "sub" }\ntarget "default" { context = SRC }\n'
    for (const front of VALUES) assert.ok(isKeptFound('docker-bake.hcl', text, `${front}; docker buildx bake -f docker-bake.hcl`), front)
  })
})
