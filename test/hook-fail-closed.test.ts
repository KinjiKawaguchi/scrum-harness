import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Config } from '../src/config.ts'
import { COULD_NOT_DECIDE, guarded } from '../src/hooks/fail-closed.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { MOST_DEPTH, simpleCommands, TOO_DEEP } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const decision = (stdout: unknown): string | undefined => (stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision

describe('a hook that fails before it has decided', () => {
  const p = () => paths(mkdtempSync(join(tmpdir(), 'scrum-fail-closed-')))

  it('refuses the call at PreToolUse with a reason that says nothing of what failed, and records the cause', () => {
    const state = p()
    const result = guarded('PreToolUse', state, () => {
      throw new Error('ENOENT: /secret/path/of/the/state')
    })
    assert.equal(decision(result.stdout), 'deny')
    assert.equal(JSON.stringify(result).includes('/secret/path'), false)
    assert.match(readFileSync(state.errors, 'utf8'), /hook PreToolUse.*\/secret\/path\/of\/the\/state/s)
  })

  it('ends quietly for every other event, and passes a result through', () => {
    for (const event of ['PostToolUse', 'Stop', 'UserPromptSubmit', 'SessionStart', 'Notification']) {
      assert.deepEqual(guarded(event, p(), () => { throw new Error('x') }), { exitCode: 0 }, event)
    }
    const fine = { exitCode: 0 as const, stdout: { decision: 'allow' } }
    assert.equal(guarded('PreToolUse', p(), () => fine), fine)
  })

  it('refuses even when the record of the failure cannot be written', () => {
    const state = p()
    writeFileSync(join(state.dir, 'log'), 'a file where the folder of the log should be')
    assert.deepEqual(guarded('PreToolUse', state, () => { throw new Error('x') }), COULD_NOT_DECIDE)
  })

  const run = (event: string, config: string | null) => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-fail-closed-cli-'))
    if (config !== null) writeFileSync(join(dir, 'config.json'), config)
    const done = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', CLI, 'hook', event], { env: { ...process.env, SCRUM_STATE_DIR: dir }, input: JSON.stringify({ session_id: 's', tool_name: 'Bash', tool_input: { command: 'ls' } }), encoding: 'utf8', timeout: 30_000 })
    return { status: done.status, stdout: done.stdout }
  }

  it('through the command: a configuration that cannot be read refuses a PreToolUse, and does nothing for another event', () => {
    const refused = run('PreToolUse', '{ not json')
    assert.equal(refused.status, 0)
    assert.equal(decision(JSON.parse(refused.stdout)), 'deny')
    assert.deepEqual(run('PostToolUse', '{ not json'), { status: 0, stdout: '' })
    assert.deepEqual(run('Stop', '{ not json'), { status: 0, stdout: '' })
  })

  it('through the command: with no configuration there is no team, and the call is let through', () => {
    assert.deepEqual(run('PreToolUse', null), { status: 0, stdout: '' })
  })

  const runWith = (event: string, config: object, prepare: (dir: string) => void = () => undefined) => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-fail-closed-cli-'))
    writeFileSync(join(dir, 'config.json'), JSON.stringify(config))
    prepare(dir)
    const done = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', CLI, 'hook', event], { env: { ...process.env, SCRUM_STATE_DIR: dir }, input: JSON.stringify({ session_id: 's', tool_name: 'Bash', tool_input: { command: 'ls' } }), encoding: 'utf8', timeout: 30_000 })
    return { status: done.status, stdout: done.stdout }
  }

  it('through the command: a configuration whose ports cannot be built refuses a PreToolUse and does nothing for another event', () => {
    const unbuildable = { ...base, adapters: { module: '/nonexistent/module.mjs' } }
    const refused = runWith('PreToolUse', unbuildable)
    assert.equal(refused.status, 0)
    assert.equal(decision(JSON.parse(refused.stdout)), 'deny')
    assert.deepEqual(runWith('PostToolUse', unbuildable), { status: 0, stdout: '' })
  })

  it('through the command: a file of words that cannot be written does not change what the hook decides, and does not end it with an error', () => {
    const done = runWith('PreToolUse', base, (dir) => mkdirSync(join(dir, 'cache', 'shell-patterns'), { recursive: true }))
    assert.deepEqual([done.status, done.stdout], [0, ''])
  })
})

describe('a command line the reader gave up on, at PreToolUse', () => {
  const owned = { ...base, mergeNotice: { logins: ['train'], ids: [], label: 'merge-ready' } } as Config
  const deep = `echo ${'$(('.repeat(6000)}1${'))'.repeat(6000)}; gh pr create --title t --body Why`
  const call = (command: string) => ({ session_id: 's', tool_name: 'Bash', tool_input: { command } })
  const deps = (name: string | null, config: Config): HookDeps => ({
    p: paths(mkdtempSync(join(tmpdir(), 'scrum-fail-closed-hook-'))), config, now: NOW, identity: name === null ? null : { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnCheckpoint: () => undefined, spawnMoveRefused: () => undefined,
  })

  it('is refused to a member, to the lead, and with the owner\'s messages off, before any guard reads words', () => {
    for (const name of ['SWE1', 'TechLead']) {
      assert.equal(decision(handleHook('PreToolUse', call(deep), deps(name, owned)).stdout), 'deny', name)
      assert.equal(decision(handleHook('PreToolUse', call(deep), deps(name, base)).stdout), 'deny', `${name}, no merge notice`)
    }
  })

  const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`
  const inShell = (text: string): string => `bash -c ${quoted(text)}`
  const inEval = (text: string): string => `eval ${quoted(text)}`
  const wrapped = (wrap: (text: string) => string, times: number, text: string): string => (times === 0 ? text : wrapped(wrap, times - 1, wrap(text)))
  const REFUSED_FOR_ITS_WORDS = /runtime command/

  it('is refused when it is only inside a shell\'s string or an eval, whoever follows it', () => {
    for (const line of [inShell(deep), inEval(deep), `ls; ${inShell(deep)}`, inShell(inEval(deep))]) {
      for (const name of ['SWE1', 'TechLead']) assert.equal(decision(handleHook('PreToolUse', call(line), deps(name, owned)).stdout), 'deny', `${name}: ${line.slice(0, 30)}`)
    }
  })

  it('refuses a shell or an eval handed a string that an expansion decides, with the way out in the message, and to the sessions of the team only', () => {
    for (const line of ['bash -c "$X"', 'eval "$(ssh-agent -s)"']) {
      const result = handleHook('PreToolUse', call(line), deps('SWE1', owned))
      assert.equal(decision(result.stdout), 'deny', line)
      assert.match(JSON.stringify(result.stdout), /write the command itself in the string, or put it in a script file/, line)
      assert.notEqual(decision(handleHook('PreToolUse', call(line), { ...deps('SWE1', owned), identity: null }).stdout), 'deny', `${line}: no identity, no refusal`)
    }
  })

  it('is refused when shells or evals stand in one another past the depth that is read, and below it the guards decide on the words', () => {
    for (const wrap of [inShell, inEval]) {
      for (const times of [4, 5]) {
        const result = handleHook('PreToolUse', call(wrapped(wrap, times, 'scrum runtime < in.json')), deps('SWE1', owned))
        assert.equal(decision(result.stdout), 'deny', `${times} times`)
        assert.match(JSON.stringify(result.stdout), /cannot read/)
      }
      const read = handleHook('PreToolUse', call(wrapped(wrap, 3, 'scrum runtime < in.json')), deps('SWE1', owned))
      assert.equal(decision(read.stdout), 'deny', 'three times')
      assert.match(JSON.stringify(read.stdout), REFUSED_FOR_ITS_WORDS)
      assert.equal(handleHook('PreToolUse', call(wrapped(wrap, 5, 'ls')), deps('SWE1', owned)).stdout === undefined, false, 'five times with nothing to read in it is refused too')
    }
  })

  it('is let through to a session that is not of the team, and an ordinary line is not touched', () => {
    assert.equal(handleHook('PreToolUse', call(deep), deps(null, owned)).stdout, undefined)
    assert.equal(handleHook('PreToolUse', call('echo $(echo hi); ls'), deps('TechLead', owned)).stdout, undefined)
  })
})

describe('a command line nested deeper than the reader goes', () => {
  const nested = (levels: number): string => `echo ${'$('.repeat(levels)}x${')'.repeat(levels)}`

  it('is read up to the bound, and is one command that stands for "not read" past it, however deep it goes', () => {
    assert.equal(simpleCommands(nested(MOST_DEPTH - 1)).some((one) => one.words.includes(TOO_DEEP)), false)
    assert.equal(simpleCommands(nested(MOST_DEPTH + 1)).some((one) => one.words.includes(TOO_DEEP)), true)
    for (const levels of [200, 6000, 200_000]) assert.equal(simpleCommands(nested(levels)).some((one) => one.words.includes(TOO_DEEP)), true, `${levels}`)
  })

  it('is flagged through arithmetic expansions and backticks nested in substitutions too, and a line that is not deep is not flagged', () => {
    assert.equal(simpleCommands(`echo ${'$(('.repeat(6000)}1${'))'.repeat(6000)}`).some((one) => one.words.includes(TOO_DEEP)), true)
    assert.equal(simpleCommands(`echo "${'$('.repeat(500)}x${')'.repeat(500)}"`).some((one) => one.words.includes(TOO_DEEP)), true)
    assert.equal(simpleCommands('echo $(echo `echo hi`) && ls').some((one) => one.words.includes(TOO_DEEP)), false)
  })
})
