import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commandLineOf, COMMAND_MAX, lintShellWaits, noteShellRun, readShellRuns, SHELL_WAIT_MINUTES, type ShellRunFile } from '../src/team/shell-wait.ts'
import { looksSecret } from '../src/talk/secrets.ts'
import { NOW } from './helpers.ts'

let dir: string
const identity = { sessionId: 'sid-1', name: 'app-42', pid: process.pid }
const bash = (command: string, extra: object = {}) => ({ tool_name: 'Bash', tool_input: { command, ...extra } })
const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000)
const kept = (): ShellRunFile | null => readShellRuns(dir, NOW)[0] ?? null

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'scrum-shell-'))
})

describe('noting a shell call', () => {
  it('keeps the first line of a Bash call, with when it began and who runs it', () => {
    noteShellRun(dir, identity, 'PreToolUse', bash('\n  pnpm test --watch=false\nsecond line'), NOW)
    assert.deepEqual(kept(), { sessionId: 'sid-1', name: 'app-42', pid: process.pid, run: { since: NOW.toISOString(), command: 'pnpm test --watch=false' } })
  })

  it('keeps nothing for a call that runs in the background, another tool, or a command that is no text', () => {
    noteShellRun(dir, identity, 'PreToolUse', bash('sleep 3600', { run_in_background: true }), NOW)
    noteShellRun(dir, identity, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/x' } }, NOW)
    noteShellRun(dir, identity, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 42 } }, NOW)
    assert.equal(kept(), null)
  })

  it('forgets the call at any later tool, the next prompt, the end of the turn and the end of the session; not at another tool that starts', () => {
    for (const end of ['PostToolUse', 'UserPromptSubmit', 'Stop', 'SessionEnd', 'StopFailure']) {
      noteShellRun(dir, identity, 'PreToolUse', bash('sleep 3600'), NOW)
      assert.notEqual(kept(), null, `${end}: noted`)
      noteShellRun(dir, identity, end, { tool_name: 'Read' }, at(1))
      assert.equal(kept(), null, `${end}: forgotten`)
    }
    noteShellRun(dir, identity, 'PreToolUse', bash('sleep 3600'), NOW)
    noteShellRun(dir, identity, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/x' } }, at(1))
    noteShellRun(dir, identity, 'Notification', { notification_type: 'idle_prompt' }, at(1))
    assert.equal(kept()?.run?.command, 'sleep 3600')
  })

  it('makes no file for a session that waits for nothing', () => {
    noteShellRun(dir, identity, 'Stop', {}, NOW)
    assert.deepEqual(readShellRuns(dir, NOW), [])
    assert.deepEqual(readdirSync(dir), [])
  })

  it('keeps 100 characters of the line, and only the first word of a command that looks like a secret', () => {
    assert.equal(commandLineOf('x'.repeat(300)).length, COMMAND_MAX)
    const secret = `curl -H "Authorization: Bearer ghp_${'a1B2'.repeat(6)}" https://example.com`
    assert.equal(looksSecret(secret), true)
    assert.equal(commandLineOf(secret), 'curl (the rest is not shown)')
    assert.equal(commandLineOf('echo \u202ehidden'), 'echo ?hidden')
    noteShellRun(dir, identity, 'PreToolUse', bash(secret), NOW)
    assert.equal(JSON.stringify(kept()).includes('ghp_'), false)
  })

  it('lets a session whose process is gone drop out, and one whose process is not known stay for six hours', () => {
    noteShellRun(dir, { ...identity, pid: 2 ** 22 + 99999 }, 'PreToolUse', bash('sleep 1'), NOW)
    assert.deepEqual(readShellRuns(dir, NOW), [])
    noteShellRun(dir, { ...identity, sessionId: 'sid-2', pid: null }, 'PreToolUse', bash('sleep 2'), NOW)
    assert.equal(readShellRuns(dir, at(5 * 60))[0]?.run?.command, 'sleep 2')
    assert.deepEqual(readShellRuns(dir, at(7 * 60)), [])
    writeFileSync(join(dir, 'broken.json'), '{')
    assert.deepEqual(readShellRuns(dir, at(7 * 60)), [])
  })
})

describe('M-SHELL-WAIT', () => {
  const file = (command: string, since: Date): ShellRunFile => ({ sessionId: 'sid-1', name: 'app-42', pid: process.pid, run: { since: since.toISOString(), command } })

  it(`is made from ${SHELL_WAIT_MINUTES} minutes, naming the session, the minutes and the command`, () => {
    assert.deepEqual(lintShellWaits([file('pnpm test', NOW)], at(SHELL_WAIT_MINUTES - 1)), [])
    const findings = lintShellWaits([file('pnpm test', NOW)], at(SHELL_WAIT_MINUTES + 5))
    assert.deepEqual(findings.map((one) => `${one.rule} ${one.severity} ${one.subject}`), ['M-SHELL-WAIT medium app-42'])
    assert.equal(findings[0]?.message, `app-42 has waited ${SHELL_WAIT_MINUTES + 5} minutes for its own shell command: pnpm test`)
  })

  it('says nothing of a session that waits for nothing, or whose time is not a time', () => {
    assert.deepEqual(lintShellWaits([{ ...file('x', NOW), run: null }, { ...file('x', NOW), run: { since: 'never', command: 'x' } }], at(600)), [])
  })

  it('is another finding for the next call, so that an acknowledgement of one does not silence the next', () => {
    const first = lintShellWaits([file('a', NOW)], at(60))[0]
    const second = lintShellWaits([file('a', at(10))], at(70))[0]
    assert.notEqual(first?.key, second?.key)
  })
})
