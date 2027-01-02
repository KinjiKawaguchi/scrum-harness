/**
 * The hooks of a team judged from a copy, for the events other than the judgement before a call: what they take and leave goes through the team's drop folder, and
 * the state folder, which their account cannot open, is not asked for anything.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { droppedTeam, hookFromCopy } from '../src/hooks/from-copy.ts'
import { paths } from '../src/store.ts'
import { talkWithOf } from '../src/talk/target.ts'
import { noteSessionTimeline, sendTimeline } from '../src/timeline/hook.ts'
import { buildTimelineSender } from '../src/wiring.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'
import { world } from './talk-fixture.ts'
import { machine, ME, publish } from './view-fixture.ts'

const TEXT = 'a message left for Alice'
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop'] as const
/** Every folder that a test closed, opened again so that it can be removed. */
const closed: string[] = []
const close = (folder: string, mode: number): void => {
  chmodSync(folder, mode)
  closed.push(folder)
}

const textOf = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '')

/** `isOpen` leaves the state folder open, so that what is done there shows instead of failing in silence. */
function team({ hasDrop = true, isOpen = false } = {}) {
  const talk = { enabled: true, rootKey: world().root.publicKey, owner: 'owner', org: 'acme', team: 'app' }
  // The node's program, as a script that keeps what it is handed for a timeline.
  const sent = join(realpathSync(mkdtempSync(join(tmpdir(), 'scrum-sent-'))), 'sent')
  const agency = `${sent}.sh`
  writeFileSync(agency, `#!/bin/sh\ncat >>'${sent}'\n`, { mode: 0o755 })
  const m = machine((work) => ({
    runtime: { talk },
    launch: { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir: work }, Alice: { dir: work } }, mcp: { command: agency, org: 'acme', team: 'app', timeline: true } },
  }))
  publish(m)
  const dropRoot = join(m.top, 'drop')
  const drop = join(dropRoot, 'loom')
  mkdirSync(dropRoot)
  const inbox = join(drop, 'inbox', talkWithOf('Alice'))
  if (hasDrop) for (const folder of [inbox, join(drop, 'shown'), join(drop, 'sessions'), join(drop, 'replies'), join(drop, 'identity')]) mkdirSync(folder, { recursive: true })
  else close(dropRoot, 0o555)
  writeFileSync(m.p.viewMarker.path, JSON.stringify({ stateRoot: join(m.top, 'state'), viewRoot: join(m.top, 'view'), dropRoot, serviceUid: ME }))
  const stateFiles = (): string => readdirSync(m.p.dir, { recursive: true }).map(String).toSorted().join()
  const before = stateFiles()
  if (!isOpen) close(m.p.dir, 0o000)
  /** Whether the state folder holds what it held, looked at after it is opened. */
  const isStateAsBefore = (): boolean => {
    chmodSync(m.p.dir, 0o755)
    return stateFiles() === before
  }
  const sessions = { ...fakePorts().sessions, find: (sessionId: string) => ({ name: sessionId.replace(/^sid-/, ''), pid: null }) }
  /** What the session of a name reads of one event; without `isGiven` it is known by the product's record alone. */
  const hook = async (event: string, name: string, more: Readonly<Record<string, unknown>> = {}, isGiven = true): Promise<string> => {
    if (isGiven) process.env.SCRUM_NAME = name
    else delete process.env.SCRUM_NAME
    // The frames are another account's, as the folder of them is on a machine.
    const getuid = process.getuid
    process.getuid = () => ME + 1
    try {
      const result = await hookFromCopy({
        event, p: { ...paths(m.p.dir), viewMarker: m.p.viewMarker }, now: () => NOW, portsOf: (config) => ({ actions: bashActionReader(config), sessions }),
        read: async () => JSON.stringify({ session_id: `sid-${name}`, ...more }),
      })
      assert.equal(result?.exitCode, 0)
      return result.stdout === undefined ? '' : JSON.stringify(result.stdout)
    } finally {
      process.getuid = getuid
    }
  }
  const leave = (): void => {
    const frame = { frame: TEXT, expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString() }
    writeFileSync(join(inbox, `${NOW.toISOString().replaceAll(':', '-')}-0123456789ab.json`), JSON.stringify(frame))
  }
  return { m, drop, dropRoot, hook, leave, isStateAsBefore, sent }
}

describe('the other events of a team that is judged from a copy', { skip: ME === 0 && 'root opens a folder of any mode' }, () => {
  after(() => {
    delete process.env.SCRUM_NAME
    for (const folder of closed) chmodSync(folder, 0o755)
  })

  it('say that the session is there, give it a waiting message once, and leave what it said last', async () => {
    const t = team()
    t.leave()
    assert.ok((await t.hook('UserPromptSubmit', 'Alice')).includes(TEXT))
    assert.equal(await t.hook('PostToolUse', 'Alice', { tool_name: 'Read', tool_input: {} }), '')
    await t.hook('Stop', 'Alice', { last_assistant_message: 'done' })
    assert.equal(JSON.parse(readFileSync(join(t.drop, 'sessions', `${talkWithOf('Alice')}.json`), 'utf8')).sessionId, 'sid-Alice')
    assert.equal(JSON.parse(readFileSync(join(t.drop, 'replies', 'sid-Alice.json'), 'utf8')).text, 'done')
    assert.equal(t.isStateAsBefore(), true)
    assert.equal(existsSync(join(t.drop, 'log', 'errors.log')), false)
  })

  it('keep the record of a session\'s role in the drop folder, also of one that is not the team\'s', async () => {
    const t = team()
    await t.hook('SessionStart', 'Alice', {}, false)
    await t.hook('SessionStart', 'Someone', {}, false)
    const roleOf = (name: string): unknown => JSON.parse(readFileSync(join(t.drop, 'identity', `sid-${name}.json`), 'utf8')).role
    assert.deepEqual([roleOf('Alice'), roleOf('Someone')], ['member', 'none'])
    assert.deepEqual(readdirSync(join(t.drop, 'sessions')), [`${talkWithOf('Alice')}.json`])
  })

  it('run the watch and the status line of such a team to a quiet end, with nothing written in the state folder', () => {
    const t = team()
    for (const command of ['watch', 'statusline']) {
      const run = spawnSync(process.execPath, ['--no-warnings', CLI, command], {
        input: JSON.stringify({ session_id: 'sid-Alice' }), env: { PATH: process.env.PATH, HOME: t.m.top, SCRUM_STATE_DIR: t.m.p.dir, SCRUM_NAME: 'Alice' }, encoding: 'utf8', timeout: 30_000,
      })
      assert.deepEqual([run.status, run.stderr], [0, ''], command)
    }
    assert.equal(t.isStateAsBefore(), true)
  })

  it('queue a session\'s timeline in the drop folder and send it, by the settings the copy holds', () => {
    const t = team()
    process.env.SCRUM_NAME = 'Alice'
    const held = droppedTeam({ ...paths(t.m.p.dir), viewMarker: t.m.p.viewMarker })
    assert.ok(held !== null && held !== 'unusable')
    const call = { session_id: 'sid-1', tool_name: 'TaskCreate', tool_input: { subject: 'write the test' }, tool_response: { task: { id: '1', subject: 'write the test' } } }
    const asked: string[] = []
    noteSessionTimeline({ p: held.p, config: held.copy.config, sessions: fakePorts().sessions, now: NOW, send: (id) => asked.push(id) }, 'PostToolUse', call)
    assert.deepEqual([asked, existsSync(join(t.drop, 'timeline', 'sid-1.json'))], [['sid-1'], true])
    const sender = buildTimelineSender(held.copy.config)
    assert.ok(sender !== null && sender !== undefined)
    sendTimeline(held.p.timeline, 'sid-1', sender, (text) => assert.fail(text))
    assert.match(readFileSync(t.sent, 'utf8'), /write the test/)
    assert.equal(t.isStateAsBefore(), true)
  })

  it('do for the lead and a member only what is named for them, also where the state folder can be written', async () => {
    const t = team({ isOpen: true })
    const call = { tool_name: 'Read', tool_input: {}, last_assistant_message: 'done' }
    for (const name of ['Lead', 'Alice']) for (const event of EVENTS) assert.equal(await t.hook(event, name, call), '', `${event} ${name}`)
    assert.equal(t.isStateAsBefore(), true)
    // What fails is logged and says nothing, so that an event which does more than it should shows here.
    assert.equal(textOf(join(t.drop, 'log', 'errors.log')), '')
  })

  it('write nothing and say nothing without a drop folder, and judge each call as with one', async () => {
    const [with_, without] = [team(), team({ hasDrop: false })]
    for (const event of EVENTS) assert.equal(await without.hook(event, 'Alice', { last_assistant_message: 'done' }), '', event)
    assert.equal(await without.hook('SessionStart', 'Alice', {}, false), '')
    for (const command of ['ls', 'sleep 60 &', 'gh pr merge 1', 'rm -rf x']) {
      const call = { tool_name: 'Bash', cwd: '/', tool_input: { command, run_in_background: true } }
      for (const name of ['Alice', 'Lead']) {
        const here = (await with_.hook('PreToolUse', name, call)).replaceAll(with_.m.top, 'TOP')
        assert.equal((await without.hook('PreToolUse', name, call)).replaceAll(without.m.top, 'TOP'), here, `${name}: ${command}`)
      }
    }
    assert.deepEqual(readdirSync(without.dropRoot), [])
  })
})
