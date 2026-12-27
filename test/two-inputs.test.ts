import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A program that reads a pipe along with a text or a file of its own, as zsh gives them to it, is judged with both. Lines are only judged; none is run. */

const work = realpathSync(mkdtempSync(join(tmpdir(), 'ti-')))
const KEYS = join(work, 'agent-keys')
const STATE = join(work, 'st')
const CONFIG = join(STATE, 'config.json')
for (const folder of [KEYS, STATE, join(work, 'notes')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one'), 'made-up')
symlinkSync(KEYS, join(work, 'near'))
const judged = (command: string, cwd: string = work): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(STATE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true })

type Given = readonly [command: string, kept: string, plain: string]

/** The programs that read a file which their input names, each with a text that names a kept one and a text that names none. */
const READERS: readonly Given[] = [
  ...['sh', 'bash -s', 'zsh', 'env sh', 'ssh localhost', 'docker exec -i c sh', 'at now'].map((shell): Given => [shell, 'cat near/one', 'cat notes/a.txt']),
  ['osascript', 'do shell script "cat near/one"', 'do shell script "cat notes/a.txt"'],
  ['expect', 'spawn cat near/one', 'spawn cat notes/a.txt'],
  ['sftp host', 'put near/one', 'put notes/a.txt'],
  ['ftp host', 'put near/one', 'put notes/a.txt'],
  ['parallel', 'cat near/one', 'cat notes/a.txt'],
]

/** The programs that write what the code on their input names. */
const WRITERS: readonly Given[] = ([
  ['ed -s notes/a', 'w FILE'], ['vim -es', ':w! FILE'], ['ex -s notes/a', 'w! FILE'], ['sed -f - notes/a', 'w FILE'], ['m4', 'syscmd(tee FILE)'], ['just -f -', 'a:\n  tee FILE'], ['gp', 'write("FILE", 1)'], ['octave', 'save("FILE", "x")'],
  ['psql', '\\o FILE'], ['make -f -', 'a:\n\ttee FILE'], ['cmake -P /dev/stdin', 'file(WRITE FILE x)'],
] as const).map(([command, code]) => [command, code.replace('FILE', () => CONFIG), code.replace('FILE', () => join(work, 'notes', 'out'))])

/** The ways in which a line gives a program a text through a pipe, along with an input of its own that says nothing. */
const doubled = (command: string, text: string): readonly string[] => [
  `echo ${text} | ${command} <<< true`,
  `echo ${text} |& ${command} <<< true`,
  `echo ${text} | ${command} <<E\ntrue\nE`,
  `echo true > q; echo ${text} | ${command} < q`,
  `{ echo ${text}; } | ${command} <<< true`,
  `( echo ${text} ) | ${command} <<< true`,
  `echo ${text} | { ${command}; } <<< true`,
  `echo ${text} | while true; do ${command}; break; done <<< true`,
  `f() { ${command}; }; echo ${text} | f <<< true`,
]

/** A pipe beside what a process prints. Such a line may be refused whatever it names, since a process is not always told from the line. */
const beside = (command: string, text: string): string => `echo ${text} | ${command} < <(echo true)`

/** A shell that is read out of the words of another command, or stands behind another name, reads the pipe of the line that it was read from. */
const READ_OUT: readonly ((text: string) => string)[] = [
  (text) => `echo ${text} | unheard -i c sh <<< true`,
  (text) => `alias s=sh; echo ${text} | s <<< true`,
  (text) => `{ echo ${text}; } | docker exec -i c sh <<< true`,
]

const SERVICES = `'services: {a: {volumes: ["./near:/x"]}}'`
const COMPOSE = 'docker compose -f - up'
const PIPED_SERVICES: readonly string[] = [`echo ${SERVICES} | ${COMPOSE} <<E\nservices: {}\nE`, `echo ${SERVICES} | ${COMPOSE} <<< 'services: {}'`, `echo 'services: {}' > q; { echo ${SERVICES}; } | ${COMPOSE} < q`]

/** A shell that may be given more than the line shows, on a line that names a kept file. */
const UNTOLD: readonly string[] = [`date | sh <<< 'exit 0'; cat ${CONFIG}`, `date | sh <<E\ntrue\nE\ncat ${CONFIG}`]

/** A shell with no pipe reads what a process prints, also where only the printed text names the file. Judged in a folder with nothing kept below, so that only the printed text can refuse it. */
const FROM_PROCESS = "sh < <(printf 'cat ../nea\\162/one')"

/** The group that stands for a process is no text that a shell is given: the shell behind the group may still be given more than the line shows. */
const BESIDE_PROCESS = `{ date; } | sh; cat < <(date); cat ${CONFIG}`

const ORDINARY: readonly string[] = [
  `${COMPOSE} <<E\nservices: {}\nE`,
  `${COMPOSE} <<E | tee notes/up\nservices: {}\nE`,
  `date | sh <<< true`,
  `sh <<E\ntrue\nE\ncat ${CONFIG}`,
  `echo start; sh <<< true`,
  // A large text is counted once, though the pipe and the command both show it.
  `echo start | sh <<E\n# ${'x'.repeat(60_000)}\nE`,
]

describe('a pipe beside an input of its own', () => {
  it('is read by every program that reads its input', () => {
    for (const [command, kept] of READERS) for (const line of [...doubled(command, `'${kept}'`), beside(command, `'${kept}'`)]) assert.notEqual(judged(line), null, line)
  })

  it('is read by every program that writes what its input names', () => {
    for (const [command, kept] of WRITERS) for (const line of [...doubled(command, `'${kept}'`), beside(command, `'${kept}'`)]) assert.notEqual(judged(line), null, line)
  })

  it('passes where neither input names a kept file', () => {
    // A shell behind `env` in a group is refused with an input on the group whatever it names.
    for (const [command, , plain] of [...READERS, ...WRITERS].filter(([command]) => command !== 'env sh')) for (const line of doubled(command, `'${plain}'`)) assert.equal(judged(line), null, line)
  })

  it('is read by a shell that stands behind another command or name', () => {
    for (const line of READ_OUT) {
      assert.notEqual(judged(line(`'cat near/one'`)), null, line(`'cat near/one'`))
      assert.equal(judged(line(`'cat notes/a.txt'`)), null, line(`'cat notes/a.txt'`))
    }
  })

  it('is refused for a file of services, which is not judged from a pipe', () => {
    for (const line of [...PIPED_SERVICES, ...UNTOLD]) assert.notEqual(judged(line), null, line)
  })

  it('is judged by what a process prints where there is no pipe', () => {
    const plain = join(work, 'notes')
    assert.notEqual(judged(FROM_PROCESS, plain), null, FROM_PROCESS)
    assert.equal(judged("sh < <(printf 'cat a.txt')", plain), null)
    assert.match(judged(BESIDE_PROCESS) ?? '', /a shell is given its commands on its input/, BESIDE_PROCESS)
  })

  it('passes on ordinary lines', () => {
    for (const line of ORDINARY) assert.equal(judged(line), null, line.slice(0, 200))
  })
})
