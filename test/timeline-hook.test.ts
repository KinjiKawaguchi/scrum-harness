import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { TimelineOutcome } from '../src/ports/timeline.ts'
import { noteTimeline, sendTimeline } from '../src/timeline/hook.ts'
import { queuePath, readQueue } from '../src/timeline/queue.ts'

const NOW = new Date('2026-11-24T11:00:00Z')
const SESSION = { sessionId: 's1', name: 'builder' }
const CREATE = { tool_name: 'TaskCreate', tool_input: { subject: 'Build' }, tool_response: { task: { id: '1' } } }
const START = { tool_name: 'TaskUpdate', tool_input: { taskId: '1', status: 'in_progress' }, tool_response: { success: true } }

function folder(context: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'timeline-'))
  // What the script starts in the background may still be writing when the test ends.
  context.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  return dir
}

const ops = (dir: string): string[] => readQueue(queuePath(dir, SESSION.sessionId))?.pending.map((change) => change.op) ?? []

test('a timeline begins with a call that says something', (context) => {
  const dir = folder(context)
  assert.equal(noteTimeline(dir, SESSION, 'SessionStart', { source: 'startup' }, NOW), false)
  assert.equal(noteTimeline(dir, SESSION, 'PostToolUse', { tool_name: 'Agent', tool_input: {}, tool_response: { isAsync: false } }, NOW), false)
  assert.equal(existsSync(queuePath(dir, 's1')), false)
  assert.equal(noteTimeline(dir, SESSION, 'PostToolUse', CREATE, NOW), true)
  assert.deepEqual(ops(dir), ['add'])
})

test('the mark that asks for the next call stands while the session waits or its turn has ended', (context) => {
  const dir = folder(context)
  const mark = join(dir, 's1.rest')
  noteTimeline(dir, SESSION, 'PostToolUse', CREATE, NOW)
  noteTimeline(dir, SESSION, 'PostToolUse', START, NOW)
  assert.equal(existsSync(mark), false)
  noteTimeline(dir, SESSION, 'Stop', {}, NOW)
  assert.equal(existsSync(mark), true)
  noteTimeline(dir, SESSION, 'PostToolUse', { tool_name: 'Bash', tool_input: {}, tool_response: {} }, NOW)
  assert.equal(existsSync(mark), false)
  assert.deepEqual(ops(dir), ['add', 'start', 'pause', 'resume'])
})

const ORDINARY = { tool_name: 'Bash', tool_input: {}, tool_response: {} }

test('a mark that does not fit the queue is put right by the next call, and none is touched without the lock', (context) => {
  const dir = folder(context)
  const mark = join(dir, 's1.rest')
  noteTimeline(dir, SESSION, 'PostToolUse', CREATE, NOW)
  writeFileSync(mark, '')
  const lock = `${queuePath(dir, 's1')}.lock`
  // Another live process of this user holds the lock.
  writeFileSync(lock, String(process.ppid))
  noteTimeline(dir, SESSION, 'PostToolUse', ORDINARY, NOW)
  assert.equal(existsSync(mark), true)
  rmSync(lock)
  noteTimeline(dir, SESSION, 'PostToolUse', ORDINARY, NOW)
  assert.equal(existsSync(mark), false)
})

test('the mark stands until the steps of a session taken up again are started', (context) => {
  const dir = folder(context)
  const mark = join(dir, 's1.rest')
  noteTimeline(dir, SESSION, 'PostToolUse', CREATE, NOW)
  noteTimeline(dir, SESSION, 'PostToolUse', START, NOW)
  noteTimeline(dir, SESSION, 'SessionStart', { source: 'resume' }, NOW)
  assert.equal(existsSync(mark), true)
  noteTimeline(dir, SESSION, 'PostToolUse', ORDINARY, NOW)
  assert.equal(existsSync(mark), false)
  assert.deepEqual(ops(dir), ['add', 'start', 'begin', 'start'])
})

test('a session id that cannot be a file of this folder is not noted', (context) => {
  const dir = folder(context)
  assert.equal(noteTimeline(dir, { sessionId: '../s1', name: 'builder' }, 'PostToolUse', CREATE, NOW), false)
  writeFileSync(queuePath(dir, 'S1'), JSON.stringify({ name: 'builder', seq: 1, pending: [{ op: 'wait', seq: 1, at: NOW.toISOString() }], told: {} }))
  sendTimeline(dir, 'S1', () => assert.fail('sent'), () => {}, 0)
})

test('a program without the command is told of once, and old files are removed', (context) => {
  const dir = folder(context)
  const old = join(dir, 'old.json')
  writeFileSync(old, '{}')
  utimesSync(old, new Date(0), new Date(0))
  const told: string[] = []
  let calls = 0
  const send = (): TimelineOutcome => {
    // A sender that does not stop fails the test rather than hang it.
    assert.ok((calls += 1) < 10, 'sent too often')
    return 'unsupported'
  }
  for (const sessionId of ['s1', 's2']) {
    noteTimeline(dir, { sessionId, name: 'builder' }, 'PostToolUse', CREATE, NOW)
    sendTimeline(dir, sessionId, send, (text) => told.push(text), 0)
  }
  assert.equal(told.length, 1)
  assert.match(told[0] ?? '', /timeline send/)
  assert.equal(existsSync(old), false)
  assert.equal(readQueue(queuePath(dir, 's1'))?.pending.length, 1)
})

const SCRUM = fileURLToPath(new URL('../bin/scrum', import.meta.url))

type Setting = {
  /** Line 9 of shell-patterns; null for no file at all */
  readonly flag?: string | null
  readonly files?: readonly string[]
  /** The role an identity record gives the session, in place of a name the session is started with */
  readonly role?: string
  readonly isDropped?: boolean
}

/** What `bin/scrum hook <event>` hands to node for a member's call, with a stand-in that records the words it is run with, and what the script printed as errors. */
function run(context: TestContext, event: string, input: unknown, setting: Setting = {}): { asked: string; errors: string } {
  const dir = folder(context)
  const state = join(dir, 'state')
  const bin = join(dir, 'bin')
  const log = join(dir, 'asked')
  const kept = setting.isDropped === true ? join(dir, 'drop') : join(state, 'cache')
  for (const made of [join(kept, 'timeline'), join(state, 'cache'), join(state, 'identity'), bin]) mkdirSync(made, { recursive: true })
  writeFileSync(join(bin, 'node'), '#!/bin/sh\ncat >/dev/null\nprintf "%s\\n" "$3 $4" >>"$ASKED"\n')
  chmodSync(join(bin, 'node'), 0o755)
  if (setting.flag !== null) writeFileSync(join(state, 'cache', 'shell-patterns'), `gh pr merge\n\n0\n0\nlead\nbuilder\n0\n0\n${setting.flag ?? '1'}\n`)
  for (const name of setting.files ?? []) writeFileSync(join(kept, 'timeline', name), '{}')
  if (setting.role !== undefined) writeFileSync(join(state, 'identity', 's1.json'), `{\n "role": "${setting.role}"\n}\n`)
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    SCRUM_STATE_DIR: state,
    ASKED: log,
    HOME: dir,
    ...(setting.role === undefined ? { SCRUM_NAME: 'builder' } : {}),
    ...(setting.isDropped === true ? { SCRUM_DROP_DIR: kept } : {}),
  }
  const done = spawnSync(SCRUM, ['hook', event], { input: JSON.stringify(input), env, encoding: 'utf8' })
  assert.equal(done.status, 0, done.stderr)
  return { asked: existsSync(log) ? readFileSync(log, 'utf8') : '', errors: done.stderr }
}

const asked = (context: TestContext, event: string, input: unknown, setting: Setting = {}): string => run(context, event, input, setting).asked

const call = (tool_name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ session_id: 's1', tool_name, tool_input: {}, tool_response: extra })

test('the shell asks node about the calls that change a timeline, and no other', (context) => {
  for (const tool of ['TaskCreate', 'TaskUpdate', 'Agent', 'SubagentHandback']) assert.match(asked(context, 'PostToolUse', call(tool)), /^timeline PostToolUse$/m, tool)
  assert.match(asked(context, 'PostToolUse', call('Bash', { backgroundTaskId: 'b1' })), /^timeline PostToolUse$/m)
  assert.doesNotMatch(asked(context, 'PostToolUse', call('Bash')), /timeline/)
  assert.match(asked(context, 'PostToolUse', call('Bash'), { files: ['s1.rest'] }), /^timeline PostToolUse$/m)
})

test('the other events are asked about once the session has a timeline, and nothing is with the setting off', (context) => {
  for (const event of ['UserPromptSubmit', 'Stop', 'SessionStart', 'SessionEnd', 'Notification']) {
    assert.doesNotMatch(asked(context, event, { session_id: 's1' }), /timeline/, event)
    assert.match(asked(context, event, { session_id: 's1' }, { files: ['s1.json'] }), new RegExp(`^timeline ${event}$`, 'm'), event)
  }
  assert.doesNotMatch(asked(context, 'PostToolUse', call('TaskCreate'), { flag: '0' }), /timeline/)
  // A file of patterns written before the setting existed, or not written yet, asks nothing and says nothing.
  assert.deepEqual(run(context, 'PostToolUse', call('TaskCreate'), { flag: null }).errors, '')
  assert.doesNotMatch(asked(context, 'PostToolUse', call('TaskCreate'), { flag: null }), /timeline/)
})

test('a session outside the team and an event that changes no timeline are not asked about', (context) => {
  assert.doesNotMatch(asked(context, 'PostToolUse', call('TaskCreate'), { role: 'none' }), /timeline/)
  assert.doesNotMatch(asked(context, 'PostToolUse', call('TaskCreate'), { role: 'liaison' }), /timeline/)
  assert.match(asked(context, 'PostToolUse', call('TaskCreate'), { role: 'member' }), /^timeline PostToolUse$/m)
  assert.doesNotMatch(asked(context, 'StopFailure', { session_id: 's1' }, { files: ['s1.json'] }), /timeline/)
})

test('a session of a team user finds its files where it may write', (context) => {
  assert.match(asked(context, 'Stop', { session_id: 's1' }, { files: ['s1.json'], isDropped: true }), /^timeline Stop$/m)
})
