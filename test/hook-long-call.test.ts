import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MOST_COMMAND_CHARACTERS } from '../src/hooks/shell-words.ts'

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
const EXAMPLE = fileURLToPath(new URL('../config.example.json', import.meta.url))
/** A file of patterns of a team whose words none of the plain lines below say. */
const WHOLE = '\nset-status\n0\n0\nLead\nSWE1\n1\n0\n'
/** The time a hook has: an answer that comes later than this stops nothing. */
const HOOK_MILLISECONDS = 10_000
const LONG = 100_000
/** The most characters of a call's input that the script looks at itself. */
const LOOKED_AT = 10_000

const made: string[] = []
after(() => made.forEach((folder) => rmSync(folder, { recursive: true, force: true })))

/** A home with the state folder of a team in it, and bin/scrum as a session's hook runs it there. */
function team(prefix: string) {
  const home = mkdtempSync(join(tmpdir(), prefix))
  made.push(home)
  const state = join(home, '.claude', 'scrum')
  const project = join(home, 'app')
  for (const folder of [join(state, 'cache'), join(home, 'bin'), project]) mkdirSync(folder, { recursive: true })
  const rawOf = (tool: string, input: object): string => JSON.stringify({ session_id: 'sid-1', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: project })
  const ask = (tool: string, input: object, path = '/usr/bin:/bin', extra: Readonly<Record<string, string>> = {}) => {
    const raw = rawOf(tool, input)
    const env = { PATH: path, HOME: home, SCRUM_STATE_DIR: state, SCRUM_NAME: 'SWE1', ...extra }
    const begun = Date.now()
    const done = spawnSync('/bin/sh', [BIN, 'hook', 'PreToolUse'], { input: raw, env, cwd: project, encoding: 'utf8', timeout: 60_000, maxBuffer: 8_000_000 })
    return { status: done.status, stdout: done.stdout, stderr: done.stderr, milliseconds: Date.now() - begun }
  }
  return { home, state, project, ask, rawOf }
}

/** bin/scrum with a `node` that only records that it was started. */
function routing() {
  const { home, state, ask, rawOf } = team('long-call-')
  writeFileSync(join(state, 'cache', 'shell-patterns'), WHOLE)
  const started = join(home, 'started.log')
  writeFileSync(join(home, 'bin', 'node'), `#!/bin/sh\necho started >>${started}\ncat >/dev/null\n`)
  chmodSync(join(home, 'bin', 'node'), 0o755)
  const isAsked = (tool: string, input: object): boolean => {
    rmSync(started, { force: true })
    assert.equal(ask(tool, input, `${join(home, 'bin')}:/usr/bin:/bin`).status, 0)
    return existsSync(started)
  }
  /** A plain command that makes the whole input of its call just so many characters long. */
  const fillingInput = (characters: number) => ({ command: `echo ${'a'.repeat(characters - rawOf('Bash', { command: 'echo ' }).length)}` })
  return { isAsked, line: (command: string) => isAsked('Bash', { command }), fillingInput }
}

describe('a long PreToolUse call', () => {
  it('is asked of node whatever it says, where a short one that says the same is not', () => {
    const { isAsked, line } = routing()
    assert.equal(line('ls -la'), false)
    for (const command of [`echo ${'a '.repeat(LONG)}`, `echo ${'"a" '.repeat(LONG)}`, `echo ${'a '.repeat(LONG)}; rm x`, `rm x; echo ${'a '.repeat(LONG)}`]) {
      assert.equal(line(command), true, command.slice(0, 20))
    }
    assert.equal(isAsked('Write', { file_path: '/made-up/notes.txt', content: 'a '.repeat(LONG) }), true)
  })

  it('is told from a short one by the length of its whole input, to the character', () => {
    const { isAsked, fillingInput } = routing()
    assert.equal(isAsked('Bash', fillingInput(LOOKED_AT)), false)
    assert.equal(isAsked('Bash', fillingInput(LOOKED_AT + 1)), true)
  })

  it('is answered within the time of a hook as the line grows: as a short one is, or refused with a way out', () => {
    const { ask, project, state } = team('long-grows-')
    copyFileSync(EXAMPLE, join(state, 'config.json'))
    const line = (characters: number) => ask('Bash', { command: `echo ${'a '.repeat(characters / 2)}` }, process.env.PATH)
    const short = line(2)
    for (const characters of [1_000, LOOKED_AT / 2, LOOKED_AT * 2, LONG]) {
      const done = line(characters)
      // How many words can be judged in the time a hook has depends on the machine.
      const isRefused = /"permissionDecision":"deny".*split the line/.test(done.stdout)
      assert.ok(isRefused || (done.status === short.status && done.stdout === short.stdout), `${characters} characters: ${done.status} ${done.stdout}`)
      assert.ok(done.milliseconds < HOOK_MILLISECONDS, `${characters} characters: answered in ${done.milliseconds} ms`)
    }
  })

  it('is answered within the time of a hook: a line too long to be read is refused with a way out', () => {
    const { ask, project } = team('long-real-')
    copyFileSync(EXAMPLE, join(project, '..', '.claude', 'scrum', 'config.json'))
    const done = ask('Bash', { command: `echo ${'a '.repeat(MOST_COMMAND_CHARACTERS)}` }, process.env.PATH)
    assert.match(done.stdout, /"permissionDecision":"deny".*too long to be read.*run a short line/)
    assert.ok(done.milliseconds < HOOK_MILLISECONDS, `answered in ${done.milliseconds} ms`)
  })

  it('is not given more time for what the script looks at first: the wait for node is counted from the start of the call', () => {
    const { home, state, ask } = team('long-slow-')
    writeFileSync(join(state, 'cache', 'shell-patterns'), WHOLE)
    for (const [name, text] of [['grep', '/bin/sleep 1\nexec /usr/bin/grep "$@"'], ['node', 'exec /bin/sleep 30']] as const) {
      writeFileSync(join(home, 'bin', name), `#!/bin/sh\n${text}\n`)
      chmodSync(join(home, 'bin', name), 0o755)
    }
    const done = ask('Bash', { command: 'rm x' }, `${join(home, 'bin')}:/usr/bin:/bin`, { SCRUM_PRE_WAIT_SECONDS: '5' })
    assert.equal(done.status, 2, done.stderr)
    assert.match(done.stderr, /did not answer/)
    // Four looks of a second each, then node: a wait counted from when node is started would end after eight seconds or more.
    assert.ok(done.milliseconds < 7500, `answered in ${done.milliseconds} ms`)
  })

  it('that writes much text with a file tool gets the answer a short one gets, within the time of a hook', () => {
    const { ask, project, state } = team('long-write-')
    copyFileSync(EXAMPLE, join(state, 'config.json'))
    const content = 'word '.repeat(LONG * 4)
    for (const [tool, input] of [
      ['Write', { file_path: join(project, 'notes.txt'), content }],
      ['Edit', { file_path: join(project, 'notes.txt'), old_string: content, new_string: content }],
      ['Write', { file_path: join(state, 'config.json'), content }],
    ] as const) {
      const long = ask(tool, input, process.env.PATH)
      const short = ask(tool, { ...input, ...('content' in input ? { content: 'word' } : { old_string: 'word', new_string: 'word' }) }, process.env.PATH)
      assert.equal(long.status, short.status, `${tool} ${input.file_path}`)
      assert.equal(long.stdout, short.stdout, `${tool} ${input.file_path}`)
      assert.ok(long.milliseconds < HOOK_MILLISECONDS, `${tool}: answered in ${long.milliseconds} ms`)
    }
  })
})
