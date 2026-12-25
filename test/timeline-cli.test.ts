/** `scrum timeline <event>` and the sender it starts, with a stand-in for the node's program, and the settings that turn them on. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { writeShellPatterns } from '../src/cli-commands.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { readLaunch } from '../src/members/config.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const EXAMPLE = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8')) as Record<string, unknown>
const CREATE = { session_id: 's1', tool_name: 'TaskCreate', tool_input: { subject: 'Build' }, tool_response: { task: { id: '1' } } }

const teamWith = (mcp: Record<string, unknown>): Record<string, unknown> => ({ ...EXAMPLE, techlead: 'lead', members: ['builder'], launch: { tmuxSession: 't', members: {}, mcp: { org: 'acme', team: 'app', ...mcp } } })

type Team = { readonly state: string; readonly calls: () => string; readonly scrum: (name: string, words: readonly string[], input?: unknown) => void }

/** A state folder of a team whose node program is a stand-in that records how it is run and what it is given. */
function team(context: TestContext, timeline: boolean, ending = 'exit 0'): Team {
  const dir = mkdtempSync(join(tmpdir(), 'timeline-'))
  // A sender that is still ending may write when the test ends.
  context.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const state = join(dir, 'state')
  const program = join(dir, 'agency')
  const log = join(dir, 'calls')
  mkdirSync(state, { recursive: true })
  writeFileSync(program, `#!/bin/sh\nprintf '%s ' "$@" >>"${log}"\ncat >>"${log}"\nprintf '\\n' >>"${log}"\n${ending}\n`)
  chmodSync(program, 0o755)
  writeFileSync(join(state, 'config.json'), JSON.stringify(teamWith({ command: program, timeline })))
  const scrum = (name: string, words: readonly string[], input: unknown = {}): void => {
    const env = { PATH: '/usr/bin:/bin', HOME: dir, SCRUM_STATE_DIR: state, SCRUM_NAME: name }
    const done = spawnSync(process.execPath, ['--no-warnings', CLI, ...words], { input: JSON.stringify(input), env, encoding: 'utf8' })
    assert.equal(done.status, 0, done.stderr)
  }
  return { state, scrum, calls: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') }
}

const queueOf = (state: string): string => join(state, 'cache', 'timeline', 's1.json')

/** Whether the sender has nothing left and is over, so that the folder is no longer written to and can be removed. */
const isSent = (state: string): boolean => readFileSync(queueOf(state), 'utf8').includes('"pending": []') && !existsSync(`${queueOf(state)}.sending`)

async function until(isThere: () => boolean): Promise<void> {
  for (let waited = 0; !isThere(); waited += 100) {
    assert.ok(waited < 20_000, 'it did not happen')
    await sleep(100)
  }
}

test('a member\'s call is queued and sent under its name', async (context) => {
  const one = team(context, true)
  one.scrum('builder', ['timeline', 'PostToolUse'], CREATE)
  await until(() => one.calls().includes('"op":"add"') && isSent(one.state))
  assert.match(one.calls(), /^timeline send --org acme --team app --as builder \{"session":"s1"/)
})

test('a session outside the team, and a team with the setting off, note and send nothing', (context) => {
  const on = team(context, true)
  on.scrum('stranger', ['timeline', 'PostToolUse'], CREATE)
  assert.equal(existsSync(queueOf(on.state)), false)
  const off = team(context, false)
  off.scrum('builder', ['timeline', 'PostToolUse'], CREATE)
  assert.equal(existsSync(queueOf(off.state)), false)
  mkdirSync(join(off.state, 'cache', 'timeline'), { recursive: true })
  writeFileSync(queueOf(off.state), JSON.stringify({ name: 'builder', seq: 1, pending: [{ op: 'wait', seq: 1, at: '2026-11-24T11:00:00Z' }], told: {} }))
  off.scrum('builder', ['timeline-send', 's1'])
  assert.equal(off.calls(), '')
})

test('the lead sends a timeline, and the liaison none', async (context) => {
  const one = team(context, true)
  const file = join(one.state, 'config.json')
  const config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  writeFileSync(file, JSON.stringify({ ...config, alerts: { ...(EXAMPLE.alerts as Record<string, unknown>), enabled: true, liaison: 'desk' } }))
  one.scrum('desk', ['timeline', 'PostToolUse'], CREATE)
  assert.equal(existsSync(queueOf(one.state)), false)
  one.scrum('lead', ['timeline', 'PostToolUse'], CREATE)
  await until(() => one.calls().includes('--as lead') && isSent(one.state))
})

test('a program without the command is told of in the log of errors, and the hook goes through', async (context) => {
  const one = team(context, true, `echo "error: unrecognized subcommand 'timeline'" >&2\nexit 2`)
  one.scrum('builder', ['timeline', 'PostToolUse'], CREATE)
  const errors = join(one.state, 'log', 'errors.log')
  await until(() => existsSync(errors) && readFileSync(errors, 'utf8').includes('timeline send'))
})

test('the setting is read as true or false, and line 9 of the patterns says it', (context) => {
  const read = (timeline: unknown) => readLaunch({ tmuxSession: 't', members: {}, mcp: { org: 'acme', team: 'app', timeline } })
  assert.equal(read(true).launch?.mcp?.timeline, true)
  assert.equal(read(false).launch?.mcp?.timeline, undefined)
  assert.equal(read(false).problems.length, 0)
  assert.equal(read('yes').launch?.mcp, undefined)
  assert.match(read('yes').problems[0]?.text ?? '', /timeline \(true or false\)/)
  const state = mkdtempSync(join(tmpdir(), 'timeline-'))
  context.after(() => rmSync(state, { recursive: true, force: true }))
  for (const [timeline, line] of [[true, '1'], [false, '0']] as const) {
    writeShellPatterns(paths(state), parseConfig(teamWith({ timeline })) as Config, fakePorts())
    assert.equal(readFileSync(paths(state).shellPatterns, 'utf8').split('\n')[8], line)
  }
})
