import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { COULD_NOT_DECIDE, guarded } from '../src/hooks/fail-closed.ts'
import { MOST_DEPTH, simpleCommands, TOO_DEEP } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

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
