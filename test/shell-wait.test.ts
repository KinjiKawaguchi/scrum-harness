import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintShellWaits, noteShellRun, readShellRuns, SHELL_WAIT_MINUTES, type ShellRunFile } from '../src/team/shell-wait.ts'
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
  it('keeps the name of the program of a Bash call, with when it began and who runs it, and no argument', () => {
    noteShellRun(dir, identity, 'PreToolUse', bash('\n  pnpm test --watch=false --token=abc123\nsecond line'), NOW)
    assert.deepEqual(kept(), { sessionId: 'sid-1', name: 'app-42', pid: process.pid, run: { since: NOW.toISOString(), command: 'pnpm' } })
    assert.equal(readFileSync(join(dir, 'sid-1.json'), 'utf8').includes('abc123'), false)
  })

  it('writes the note for the user only: the file 0600 and its folder 0700', () => {
    const own = join(dir, 'runs')
    noteShellRun(own, identity, 'PreToolUse', bash('sleep 3600'), NOW)
    assert.equal(statSync(own).mode & 0o777, 0o700)
    assert.equal(statSync(join(own, 'sid-1.json')).mode & 0o777, 0o600)
    const older = join(dir, 'older')
    mkdirSync(older, { mode: 0o755 })
    chmodSync(older, 0o755)
    noteShellRun(older, identity, 'PreToolUse', bash('sleep 3600'), NOW)
    assert.equal(statSync(older).mode & 0o777, 0o700, 'a folder that was there is made private too')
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
      assert.equal(existsSync(join(dir, 'sid-1.json')), false, `${end}: the file is removed, not emptied`)
    }
    noteShellRun(dir, identity, 'PreToolUse', bash('sleep 3600'), NOW)
    noteShellRun(dir, identity, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/x' } }, at(1))
    noteShellRun(dir, identity, 'Notification', { notification_type: 'idle_prompt' }, at(1))
    assert.equal(kept()?.run.command, 'sleep')
  })

  it('leaves the note of another name alone: it is neither removed nor overwritten by a call that names the same session id', () => {
    noteShellRun(dir, identity, 'PreToolUse', bash('sleep 3600'), NOW)
    const other = { ...identity, name: 'app-43' }
    noteShellRun(dir, other, 'Stop', {}, at(1))
    noteShellRun(dir, other, 'PostToolUse', { tool_name: 'Read' }, at(1))
    noteShellRun(dir, other, 'PreToolUse', bash('cargo build'), at(1))
    assert.deepEqual(kept(), { sessionId: 'sid-1', name: 'app-42', pid: process.pid, run: { since: NOW.toISOString(), command: 'sleep' } })
    noteShellRun(dir, identity, 'Stop', {}, at(2))
    assert.equal(kept(), null)
  })

  it('makes no file for a session that waits for nothing', () => {
    noteShellRun(dir, identity, 'Stop', {}, NOW)
    assert.deepEqual(readShellRuns(dir, NOW), [])
    assert.deepEqual(readdirSync(dir), [])
  })

  it('lets a session whose process is gone drop out, and one whose process is not known stay for six hours', () => {
    noteShellRun(dir, { ...identity, pid: 2 ** 22 + 99999 }, 'PreToolUse', bash('sleep 1'), NOW)
    assert.deepEqual(readShellRuns(dir, NOW), [])
    noteShellRun(dir, { ...identity, sessionId: 'sid-2', pid: null }, 'PreToolUse', bash('sleep 2'), NOW)
    assert.equal(readShellRuns(dir, at(5 * 60))[0]?.run.command, 'sleep')
    assert.deepEqual(readShellRuns(dir, at(7 * 60)), [])
    assert.deepEqual(readdirSync(dir), [], 'the files of sessions that are gone are removed')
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

  it('says nothing of a session whose time is not a time', () => {
    assert.deepEqual(lintShellWaits([{ ...file('x', NOW), run: { since: 'never', command: 'x' } }], at(600)), [])
  })

  it('is another finding for the next call, so that an acknowledgement of one does not silence the next', () => {
    const first = lintShellWaits([file('a', NOW)], at(60))[0]
    const second = lintShellWaits([file('a', at(10))], at(70))[0]
    assert.notEqual(first?.key, second?.key)
  })
})

describe('a drop folder of shell notes that holds more than one reading takes', () => {
  it('lets a waiting one be read at the next reading, with only the latest of each name kept of what was ahead of it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-shell-drop-'))
    const note = (name: string, sessionId: string): string => JSON.stringify({ sessionId, name, pid: process.pid, run: { since: NOW.toISOString(), command: 'make' } })
    const put = (file: string, text: string, at: number): void => {
      writeFileSync(join(dir, file), text)
      utimesSync(join(dir, file), at, at)
    }
    for (let n = 0; n < 400; n += 1) put(`before-${n}.json`, note('app-42', `sid-a${n}`), 500)
    put('other.json', note('app-43', 'sid-other'), 1000)
    for (let n = 0; n < 400; n += 1) put(`after-${n}.json`, note('app-42', `sid-b${n}`), 2000)
    const names = new Set(['app-42', 'app-43'])
    const read = (): readonly string[] => [...new Set(readShellRuns(dir, NOW, true, names, -2, undefined, () => undefined).map((one) => one.name))].toSorted()
    assert.deepEqual(read(), ['app-42'])
    assert.deepEqual(read(), ['app-42', 'app-43'])
  })
})
