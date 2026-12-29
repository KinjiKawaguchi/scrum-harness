import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { changeLockOf } from '../src/agency-runtime/change-store.ts'
import { settleTaken } from '../src/agency-runtime/settle-taken.ts'
import { lintTaken } from '../src/agency-runtime/task-taken-check.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import type { Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { watchFor } from '../src/watch-role.ts'
import { allTaken, readTaken, releaseTaken, takeTaken, takenDirOf } from '../src/notices/task-taken.ts'
import { writeJson } from '../src/store.ts'
import { assign, config, ID, ID2, own, setStatus, world } from './task-change-world.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW, snapshot } from './helpers.ts'

const items = [
  own(1, { title: 'a secret title', status: 'Next', assignee: 'SWE1' }),
  own(2, { title: 'a secret title', status: 'In Progress', assignee: 'SWE1' }),
]
const doing = { status: 'inProgress', assignee: 'SWE1' }
const after = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
const dirOf = (w: ReturnType<typeof world>) => takenDirOf(w.p.dir)
const told = (w: ReturnType<typeof world>, name: string, now: Date = NOW) => takeTaken(dirOf(w), name, now)

describe('a task taken from an agent', () => {
  it('is told once to the holder, the new holder and the lead, with no word of the task', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing))
    const [holder = '', next = '', lead = ''] = ['SWE1', 'SWE2', 'TechLead'].map((name) => told(w, name) ?? '')
    assert.match(holder, /app#2 is now Next, assigned to SWE2 \(the owner decided it\)\. It was In Progress, assigned to SWE1\. Stop work on it/)
    assert.match(next, /Read the task's comments and branch/)
    assert.doesNotMatch(lead, /Stop work|Read the task/)
    assert.doesNotMatch(`${holder}${next}${lead}`, /secret/)
    assert.deepEqual(['SWE1', 'SWE2', 'TechLead', 'SWE3'].map((name) => told(w, name)), [null, null, null, null])
  })

  it('is told when setStatus moves it out of In Progress, and when it was not in progress and goes to another', () => {
    const moved = world(items)
    moved.run(setStatus('app#2', 'backlog', doing))
    assert.match(told(moved, 'SWE1') ?? '', /is now Backlog, assigned to SWE1.*Stop work/)
    assert.notEqual(told(moved, 'TechLead'), null)
    const given = world(items)
    given.run(assign('app#1', null, { status: 'next', assignee: 'SWE1' }))
    assert.match(told(given, 'SWE1') ?? '', /assigned to no one/)
  })

  it('is told to nobody when nothing is taken', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE1', doing))
    w.run(setStatus('app#1', 'backlog', { status: 'next', assignee: 'SWE1' }, { id: ID2 }))
    assert.deepEqual(allTaken(dirOf(w)), [])
  })

  it('is not told when a moveTicket is the holder\'s own, and is when it is another\'s', () => {
    const w = world(items)
    w.run({ op: 'moveTicket', target: 'app#2', status: 'next', from: 'SWE1' })
    assert.deepEqual(allTaken(dirOf(w)), [])
    const another = world(items)
    another.run({ op: 'moveTicket', target: 'app#2', status: 'next', from: 'SWE3' })
    assert.match(told(another, 'SWE1') ?? '', /is now Next, assigned to SWE1 \(SWE3 moved it\).*Stop work/)
    assert.notEqual(told(another, 'TechLead'), null)
  })

  it('is not held for the holder\'s own move, however their name is written there', () => {
    const w = world(items)
    w.run({ op: 'moveTicket', target: 'app#2', status: 'next', from: 'swe1' })
    assert.deepEqual(allTaken(dirOf(w)), [])
  })

  it('is not held for a task that no agent of the team holds', () => {
    const w = world([own(2, { status: 'In Progress', assignee: 'alice' })])
    w.run(assign('app#2', 'SWE2', { status: 'inProgress', assignee: 'alice' }))
    assert.deepEqual(allTaken(dirOf(w)), [])
  })

  it('tells a lead who held the task once', () => {
    const w = world([own(2, { status: 'In Progress', assignee: 'TechLead' })])
    w.run(setStatus('app#2', 'next', { status: 'inProgress', assignee: 'TechLead' }))
    assert.deepEqual([told(w, 'TechLead') !== null, told(w, 'TechLead')], [true, null])
  })

  it('is released when the write was made and the run stopped before the release', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    w.move(2, { assignee: 'SWE2' })
    assert.deepEqual(w.run(assign('app#2', 'SWE2', doing)), { result: {} })
    assert.deepEqual([told(w, 'SWE1') !== null, told(w, 'SWE2') !== null], [true, true])
  })

  it('tells the holder when the Status was written and the retry finds the name not kept', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    w.run(assign('app#2', 'SWE2', doing), { unknown: ['SWE2'] })
    assert.match(told(w, 'SWE1') ?? '', /is now Next/)
  })

  it('tells the holder to stop when another has taken the task up', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    w.move(2, { assignee: 'SWE3', status: 'In Progress' })
    w.run(assign('app#2', 'SWE2', doing))
    assert.match(told(w, 'SWE1') ?? '', /is now In Progress, assigned to SWE3.*Stop work/)
  })

  it('adds a reader once however often it is released', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing))
    releaseTaken(dirOf(w), ID, { status: 'next', assignee: 'SWE2' }, [{ name: 'SWE2', role: 'newHolder' }], NOW)
    assert.equal(readTaken(dirOf(w), ID)?.to.length, 3)
  })

  it('tells nothing for a moveTicket of a task not in progress, or one that changes nothing', () => {
    const w = world(items)
    w.run({ op: 'moveTicket', target: 'app#1', status: 'release', from: 'SWE3' })
    w.run({ op: 'moveTicket', target: 'app#2', status: 'inProgress', from: 'SWE3' })
    assert.deepEqual(allTaken(dirOf(w)), [])
  })

  it('goes to the ticket session on record where the board shows the sessions\' one assignee', () => {
    const shared: Config = { ...config, launch: { tmuxSession: 'scrum', ticketAgent: 'Worker', defaults: {}, members: {}, ignoreWindows: [] } }
    const w = world([own(2, { status: 'In Progress', assignee: 'Worker' })])
    writeJson(w.p.ticketSessions, [{ name: 'app-2', ticket: { repo: 'app', number: 2 }, branch: 'ticket/2', base: 'main', worktree: '/w/app-2', startedAt: NOW.toISOString() }])
    w.run(setStatus('app#2', 'next', { status: 'inProgress', assignee: 'Worker' }), { config: shared })
    assert.match(told(w, 'app-2') ?? '', /Stop work/)
  })

  it('picks the session of that ticket, not handed over, and takes the session\'s own move as its own', () => {
    const shared: Config = { ...config, launch: { tmuxSession: 'scrum', ticketAgent: 'Worker', defaults: {}, members: {}, ignoreWindows: [] } }
    const record = (name: string, number: number, extra: object = {}) => ({ name, ticket: { repo: 'app', number }, branch: 'ticket/2', base: 'main', worktree: `/w/${name}`, startedAt: NOW.toISOString(), ...extra })
    const sessions = [record('app-9', 9), record('other-2', 2, { repo: 'bob/app' }), record('old-2', 2, { isHandedOver: true }), record('app-2', 2)]
    const moved = (from: string) => {
      const w = world([own(2, { status: 'In Progress', assignee: 'Worker' })])
      writeJson(w.p.ticketSessions, sessions)
      w.run({ op: 'moveTicket', target: 'app#2', status: 'release', from }, { config: shared })
      return allTaken(dirOf(w)).map((one) => one.to[0]?.name)
    }
    assert.deepEqual([moved('app-2'), moved('SWE3')], [[], ['app-2']])
  })

  it('drops the notice of a name the board did not keep for a task not in progress, and releases it for one that was', () => {
    const waiting = world(items)
    waiting.run(assign('app#1', 'SWE2', { status: 'next', assignee: 'SWE1' }), { unknown: ['SWE2'] })
    assert.deepEqual(allTaken(dirOf(waiting)), [])
    const working = world(items)
    working.run(assign('app#2', 'SWE2', doing), { unknown: ['SWE2'] })
    assert.match(told(working, 'SWE1') ?? '', /is now Next, assigned to SWE1.*Stop work/)
    assert.equal(told(working, 'SWE2'), null)
  })

  it('tells one notice each however the change stopped and was sent again', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    assert.equal(told(w, 'SWE1'), null, 'held back')
    w.run(assign('app#2', 'SWE2', doing))
    assert.notEqual(told(w, 'SWE1'), null)
    w.run(assign('app#2', 'SWE2', doing))
    assert.deepEqual([told(w, 'SWE1'), told(w, 'SWE2') === null], [null, false])
  })

  it('tells the holder and the lead what the board says when a retry is refused', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    w.move(2, { assignee: 'SWE3' })
    w.run(assign('app#2', 'SWE2', doing))
    assert.match(told(w, 'SWE1') ?? '', /is now Next, assigned to SWE3/)
    assert.equal(told(w, 'SWE2'), null)
  })
})

describe('a change that stopped and was not sent again', () => {
  const reread = (w: ReturnType<typeof world>, minutes: number) => saveSnapshot(w.p, { ...snapshot(w.board() as readonly BoardItem[]), fetchedAt: after(minutes).toISOString() })

  it('is released with what a read made 10 minutes after it was held says, and not with an earlier one', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    reread(w, 9)
    settleTaken(w.p, config, after(30))
    assert.equal(told(w, 'SWE1'), null)
    reread(w, 10)
    settleTaken(w.p, config, after(10))
    assert.match(told(w, 'SWE1') ?? '', /is now Next/)
    assert.notEqual(told(w, 'TechLead'), null)
  })

  it('is dropped while the board still says what it said, and left while there is no read since', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing), { fail: 'setStatus' })
    settleTaken(w.p, config, after(30))
    assert.equal(allTaken(dirOf(w)).length, 1, 'the copy is from before the notice was held')
    reread(w, 11)
    settleTaken(w.p, config, after(30))
    assert.deepEqual(allTaken(dirOf(w)), [])
  })

  it('is kept while the only read since it was held may be from before a write whose answer was lost', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing), { fail: 'setStatus' })
    reread(w, 1)
    w.move(2, { status: 'Next' })
    settleTaken(w.p, config, after(30))
    w.run(setStatus('app#2', 'next', doing), { now: after(31) })
    assert.match(told(w, 'SWE1') ?? '', /is now Next/)
  })

  it('waits anew for a read of the board when the decision is tried again', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing), { fail: 'setStatus' })
    w.run(setStatus('app#2', 'next', doing), { fail: 'setStatus', now: after(20) })
    reread(w, 25)
    settleTaken(w.p, config, after(30))
    assert.equal(allTaken(dirOf(w)).length, 1)
  })

  it('is left while a try of its decision holds the lock of the change', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing), { fail: 'setStatus' })
    reread(w, 11)
    const lock = changeLockOf(w.p.dir, ID)
    writeFileSync(lock, String(process.ppid))
    settleTaken(w.p, config, after(30))
    assert.equal(allTaken(dirOf(w)).length, 1)
    rmSync(lock)
    settleTaken(w.p, config, after(30))
    assert.deepEqual(allTaken(dirOf(w)), [])
  })

  it('tells the holder again when the task was given back and the same decision takes it once more', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    reread(w, 10)
    settleTaken(w.p, config, after(10))
    assert.notEqual(told(w, 'SWE1'), null)
    w.move(2, { status: 'In Progress' })
    w.run(assign('app#2', 'SWE2', doing), { now: after(20) })
    assert.match(told(w, 'SWE1') ?? '', /Stop work/)
  })

  it('writes nothing while the notice of an earlier try is being read: the decision is asked again', () => {
    const w = world(items)
    mkdirSync(dirOf(w), { recursive: true })
    writeFileSync(join(dirOf(w), `${ID}.json.lock`), String(process.ppid))
    assert.equal(w.run(setStatus('app#2', 'next', doing)).error?.status, 503)
    assert.deepEqual(w.written, [])
  })

  it('is released when the board does not keep the name on the try that finishes', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    assert.equal(w.run(assign('app#2', 'SWE2', doing), { unknown: ['SWE2'] }).error?.status, 400)
    assert.match(told(w, 'SWE1') ?? '', /is now Next, assigned to SWE1/)
  })

  it('claims no decision and asks no stop where a try wrote nothing and the holder moved the task on', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing), { fail: 'setStatus' })
    w.move(2, { status: 'Release' })
    assert.equal(w.run(setStatus('app#2', 'next', doing), { now: after(2) }).error?.status, 400)
    const line = told(w, 'SWE1') ?? ''
    assert.match(line, /is now Release, assigned to SWE1 \(a decision of the owner on it was not completed\).*Check the task on the board before you go on/)
    assert.doesNotMatch(line, /Stop work|owner decided/)
  })

  it('says of a move that stopped that it was not completed, and tells a holder whose name left the task to stop', () => {
    const w = world(items)
    w.run({ op: 'moveTicket', target: 'app#2', status: 'next', from: 'SWE3' }, { fail: 'setStatus' })
    w.move(2, { assignee: 'SWE3' })
    reread(w, 11)
    settleTaken(w.p, config, after(30))
    assert.match(told(w, 'SWE1') ?? '', /\(a move by SWE3 on it was not completed\).*Stop work/)
  })

  it('makes the folder of the changes\' locks for the owner of the machine alone, also where no change was made', () => {
    const w = world(items)
    w.run({ op: 'moveTicket', target: 'app#2', status: 'next', from: 'SWE3' }, { fail: 'setStatus' })
    rmSync(join(w.p.dir, 'task-changes'), { recursive: true, force: true })
    reread(w, 11)
    // A mask that lets others in, so that the mode is the one the harness asks for and not the one the run's mask leaves.
    const mask = process.umask(0o022)
    try {
      settleTaken(w.p, config, after(30))
    } finally {
      process.umask(mask)
    }
    assert.equal(statSync(join(w.p.dir, 'task-changes')).mode & 0o777, 0o700)
  })

  /** An `assign` that stopped after its first write, settled and read by the holder, who is told to check the board. */
  const readUnfinished = (board?: readonly BoardItem[]) => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    saveSnapshot(w.p, { ...snapshot(board ?? (w.board() as readonly BoardItem[])), fetchedAt: after(10).toISOString() })
    settleTaken(w.p, config, after(10))
    assert.match(told(w, 'SWE1') ?? '', /was not completed.*Check the task/)
    assert.notEqual(told(w, 'TechLead'), null)
    return w
  }

  it('tells the holder to stop when the decision is completed after they read that it was not', () => {
    for (const board of [undefined, []]) {
      const w = readUnfinished(board)
      assert.deepEqual(w.run(assign('app#2', 'SWE2', doing), { now: after(20) }), { result: {} })
      assert.match(told(w, 'SWE1') ?? '', /assigned to SWE2 \(the owner decided it\).*Stop work/)
      assert.notEqual(told(w, 'TechLead'), null)
    }
  })

  it('tells the holder once when their name left the task after they read that the decision was not completed', () => {
    const w = readUnfinished()
    w.move(2, { assignee: 'SWE3' })
    assert.equal(w.run(assign('app#2', 'SWE2', doing), { now: after(20) }).error?.status, 400)
    assert.match(told(w, 'SWE1') ?? '', /assigned to SWE3.*Stop work/)
    assert.notEqual(told(w, 'TechLead'), null)
    w.run(assign('app#2', 'SWE2', doing), { now: after(21) })
    assert.deepEqual([told(w, 'SWE1'), told(w, 'TechLead')], [null, null])
  })

  it('tells the holder again when only the Status moved on after they read that the decision was not completed', () => {
    const w = readUnfinished()
    w.move(2, { status: 'Release' })
    w.run(assign('app#2', 'SWE2', doing), { now: after(20) })
    assert.match(told(w, 'SWE1') ?? '', /is now Release, assigned to SWE1.*was not completed/)
  })

  it('tells the holder to stop when the board then says what was asked, in the words that they read', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing), { fail: 'setStatus' })
    w.move(2, { status: 'Next' })
    reread(w, 11)
    settleTaken(w.p, config, after(30))
    assert.match(told(w, 'SWE1') ?? '', /was not completed/)
    w.run(setStatus('app#2', 'next', doing), { now: after(31) })
    assert.match(told(w, 'SWE1') ?? '', /is now Next, assigned to SWE1 \(the owner decided it\).*Stop work/)
  })

  it('does not tell a reader of the owner\'s decision again when the board has moved', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing))
    assert.match(told(w, 'SWE1') ?? '', /Stop work/)
    releaseTaken(dirOf(w), ID, { status: 'backlog', assignee: 'SWE1' }, [], NOW)
    assert.equal(told(w, 'SWE1'), null)
  })

  it('is released as gone where the task left the board', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing), { fail: 'setStatus' })
    saveSnapshot(w.p, { ...snapshot([]), fetchedAt: after(11).toISOString() })
    settleTaken(w.p, config, after(30))
    assert.match(told(w, 'SWE1') ?? '', /app#2 is no longer on the team's board \(a decision of the owner on it was not completed\)\. It was In Progress.*Check the task/)
  })

  it('is released when the task is in other hands, with the Status as it was', () => {
    const w = world(items)
    w.run(assign('app#1', 'SWE2', { status: 'next', assignee: 'SWE1' }), { fail: 'assign' })
    w.move(1, { assignee: 'SWE3' })
    reread(w, 11)
    settleTaken(w.p, config, after(30))
    assert.match(told(w, 'SWE1') ?? '', /assigned to SWE3/)
  })

  it('leaves a released notice to its readers, and removes it once all have read it and no decision can come again', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing))
    w.move(2, { status: 'In Progress' })
    reread(w, 11)
    const week = 7 * 24 * 60
    settleTaken(w.p, config, after(week + 60))
    assert.equal(allTaken(dirOf(w)).length, 1, 'unread')
    told(w, 'SWE1')
    told(w, 'TechLead')
    settleTaken(w.p, config, after(week))
    assert.equal(allTaken(dirOf(w)).length, 1, 'a decision can still come again')
    settleTaken(w.p, config, after(week + 6))
    assert.deepEqual(allTaken(dirOf(w)), [])
  })

  it('tells the new holder, and the old one to stop, when the retry comes after the release', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    reread(w, 10)
    settleTaken(w.p, config, after(10))
    told(w, 'SWE1')
    w.run(assign('app#2', 'SWE2', doing), { now: after(20) })
    assert.match(told(w, 'SWE1') ?? '', /It was In Progress, assigned to SWE1\. Stop work/)
    assert.match(told(w, 'SWE2') ?? '', /assigned to SWE2/)
  })
})

describe('how a notice reaches its reader', () => {
  const hooks = (w: ReturnType<typeof world>, name: string, now: Date = NOW) => {
    const ports = fakePorts()
    const deps = { p: w.p, config, now, identity: { sessionId: `sid-${name}`, name, pid: null }, ports } as unknown as HookDeps
    return JSON.stringify(handleHook('UserPromptSubmit', { session_id: `sid-${name}` }, deps).stdout ?? '')
  }

  it('waits through a Stop, which shows nothing', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing))
    const deps = { p: w.p, config, now: NOW, identity: { sessionId: 'sid-SWE1', name: 'SWE1', pid: null }, ports: fakePorts() } as unknown as HookDeps
    handleHook('Stop', { session_id: 'sid-SWE1' }, deps)
    assert.match(hooks(w, 'SWE1'), /Task change/)
  })

  it('is put into the holder\'s context, however old, with no mergeNotice section', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing))
    assert.match(hooks(w, 'SWE1', after(48 * 60)), /Task change/)
    assert.doesNotMatch(hooks(w, 'SWE1'), /Task change/)
    assert.match(hooks(w, 'TechLead'), /Task change/)
  })

  it('reaches a session that is no member of the team', () => {
    const shared: Config = { ...config, launch: { tmuxSession: 'scrum', ticketAgent: 'Worker', defaults: {}, members: {}, ignoreWindows: [] } }
    const w = world([own(2, { status: 'In Progress', assignee: 'Worker' })])
    writeJson(w.p.ticketSessions, [{ name: 'app-2', ticket: { repo: 'app', number: 2 }, branch: 'ticket/2', base: 'main', worktree: '/w/app-2', startedAt: NOW.toISOString() }])
    w.run(setStatus('app#2', 'next', { status: 'inProgress', assignee: 'Worker' }), { config: shared })
    assert.match(hooks(w, 'app-2'), /Task change/)
  })

  it('wakes an idle member through their watch, and no one outside the team', async () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing))
    const watch = (name: string, maxMs: number) => watchFor(w.p, config, name, { maxMs, intervalMs: 10, sessionId: `sid-${name}` }, fakePorts())
    assert.equal(await watch('stranger', 50), null)
    assert.match((await watch('SWE1', 3000)) ?? '', /Task change/)
    assert.equal(await watch('SWE1', 50), null)
  })

  it('is read for the findings from the state directory', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing))
    const rules = lintAll(loadContext(w.p, config, after(30), fakePorts().sessions)).active.map((one) => one.rule)
    assert.equal(rules.includes('M-TASK-TAKEN-UNREAD'), true)
  })

  it('is no finding while the notice is held back', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    assert.deepEqual(lintTaken(allTaken(dirOf(w)), [], after(60)), [])
  })

  it('is the lead\'s finding while the holder has not read it for 30 minutes', () => {
    const w = world(items)
    w.run(setStatus('app#2', 'next', doing))
    const findings = (minutes: number) => lintTaken(allTaken(dirOf(w)), [], after(minutes)).map((one) => [one.rule, one.subject])
    assert.deepEqual([findings(29), findings(30)], [[], [['M-TASK-TAKEN-UNREAD', 'app#2']]])
    told(w, 'SWE1')
    assert.deepEqual(findings(60), [])
  })
})
