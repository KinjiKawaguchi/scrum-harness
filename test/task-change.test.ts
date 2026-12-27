import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseRuntimeRequest } from '../src/agency-runtime/request.ts'
import { loadSnapshot } from '../src/board/snapshot.ts'
import { assign, config, ID, ID2, other, own, setStatus, world } from './task-change-world.ts'
import { NOW } from './helpers.ts'

const items = [
  own(1, { status: 'Next', assignee: 'SWE1' }),
  own(2, { status: 'In Progress', assignee: 'SWE1' }),
  own(3, { status: 'Backlog' }),
  own(4, { state: 'CLOSED', status: 'Done' }),
  own(5, { status: 'Backlog', assignee: 'a\u202eb' }),
  other(6, { epic: 'app#3' }),
  other(7),
  own(8, { repo: 'bob/app' }),
  own(8),
]
const inNext = { status: 'next', assignee: 'SWE1' }
const doing = { status: 'inProgress', assignee: 'SWE1' }

describe('what tickets offers for setStatus and assign', () => {
  type Listed = { ref: string; statusWith?: string; assignWith?: string; children?: Listed[] }
  const answer = (options: Parameters<ReturnType<typeof world>['run']>[1] = {}) => world(items).run({ op: 'tickets' }, options).result as { epics: Listed[]; withoutEpic: Listed[]; assignees?: string[] }
  const targets = (listed: { epics: Listed[]; withoutEpic: Listed[] }, key: 'statusWith' | 'assignWith') =>
    [...listed.epics, ...listed.epics.flatMap((epic) => epic.children ?? []), ...listed.withoutEpic].flatMap((ticket) => ticket[key] ?? []).toSorted()

  it('gives both only for an open task the team owns, whose reference is its own and whose holder seen can carry', () => {
    const listed = answer()
    assert.deepEqual(targets(listed, 'statusWith'), ['app#1', 'app#2', 'app#3'])
    assert.deepEqual(targets(listed, 'assignWith'), ['app#1', 'app#2', 'app#3'])
    assert.deepEqual(listed.assignees, ['SWE1', 'SWE2', 'SWE3'])
  })

  it('gives neither a target nor an op the board cannot write', () => {
    const noStatus = answer({ canSetStatus: false })
    assert.deepEqual([targets(noStatus, 'statusWith'), targets(noStatus, 'assignWith'), noStatus.assignees], [[], [], undefined])
    const noClear = { ...config, scripts: { ...config.scripts, clearValue: undefined } }
    const listed = answer({ config: noClear })
    assert.deepEqual([targets(listed, 'statusWith').length, targets(listed, 'assignWith'), listed.assignees], [3, [], undefined])
    const ops = (options: Parameters<typeof answer>[0]) => (world(items).run({ op: 'describe' }, options).result as { ops: string[] }).ops.filter((op) => op === 'setStatus' || op === 'assign')
    assert.deepEqual([ops({}), ops({ canSetStatus: false }), ops({ config: noClear }), ops({ canAssign: false })], [['setStatus', 'assign'], [], ['setStatus'], ['setStatus']])
    assert.equal(world(items).run(setStatus('app#1', 'done', inNext), { canSetStatus: false }).error?.status, 503)
    assert.equal(world(items).run(assign('app#1', 'SWE2', inNext), { config: noClear }).error?.status, 503)
  })

  it('lists at most 100 names', () => {
    const members = Array.from({ length: 101 }, (_, index) => `SWE${index}`)
    assert.equal(answer({ config: { ...config, members } }).assignees?.length, 100)
  })
})

describe('the setStatus and assign requests', () => {
  const parse = (request: object) => parseRuntimeRequest(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request })) as unknown as Record<string, unknown>

  it('takes what the contract says, with no one left out', () => {
    assert.deepEqual(parse(setStatus('app#1', 'done', inNext)), { runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...setStatus('app#1', 'done', inNext) })
    assert.deepEqual(parse(assign('app#1', null, { status: 'next' })), { runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...assign('app#1', null, { status: 'next' }) })
  })

  it('refuses what does not fit as a 400', () => {
    const wrong = [{ id: 'x' }, { target: 'a b' }, { seen: {} }, { seen: { status: 'doing' } }, { seen: { status: 'next', assignee: '' } }, { seen: { status: 'next', assignee: 'a\u202eb' } }, { by: 'Owner' }, { byParticipant: '' }]
    for (const extra of wrong) assert.equal(parse(setStatus('app#1', 'done', inNext, extra)).status, 400, JSON.stringify(extra))
    assert.equal(parse(setStatus('app#1', 'doing', inNext)).status, 400)
    for (const assignee of ['', 'a\nb', 'x'.repeat(201), 3, null]) assert.equal(parse({ ...assign('app#1', null, inNext), assignee }).status, 400, JSON.stringify(assignee))
  })
})

describe('setStatus', () => {
  it('writes the Status while the board says what was seen, with one read, and keeps it in the copies', () => {
    const w = world(items)
    assert.deepEqual(w.run(setStatus('app#1', 'backlog', inNext)), { result: {} })
    assert.deepEqual([w.written, w.reads(), loadSnapshot(w.p)?.items.find((one) => one.number === 1)?.status], [['status 1 Backlog'], 1, 'Backlog'])
  })

  it('changes a child of an epic the team owns', () => {
    const w = world([own(1), own(2, { epic: 'app#1', status: 'Next' })])
    assert.deepEqual(w.run(setStatus('app#2', 'release', { status: 'next' })), { result: {} })
  })

  it('refuses a board that says something else, and writes nothing', () => {
    for (const seen of [{ status: 'backlog', assignee: 'SWE1' }, { status: 'next', assignee: 'SWE2' }, { status: 'next' }]) {
      const w = world(items)
      const answer = w.run(setStatus('app#1', 'release', seen))
      assert.deepEqual([answer.error?.status, w.written], [400, []], JSON.stringify(seen))
      assert.match(answer.error?.message ?? '', /is now next, held by SWE1/)
    }
  })

  it('takes what the board already says, writing nothing', () => {
    const w = world(items)
    assert.deepEqual(w.run(setStatus('app#1', 'next', { status: 'backlog' })), { result: {} })
    assert.deepEqual(w.written, [])
  })

  it('answers a completed id again without a write, for 7 days and 5 minutes', () => {
    const w = world(items)
    w.run(setStatus('app#1', 'backlog', inNext))
    w.move(1, { status: 'Release' })
    const later = (minutes: number) => ({ now: new Date(NOW.getTime() + minutes * 60_000) })
    assert.deepEqual(w.run(setStatus('app#1', 'backlog', inNext), later(7 * 24 * 60 + 4)), { result: {} })
    assert.equal(w.run(setStatus('app#1', 'backlog', inNext), later(7 * 24 * 60 + 6)).error?.status, 400)
    assert.deepEqual(w.written, ['status 1 Backlog'])
  })

  it('refuses a refused decision again, whatever the board says by then', () => {
    const w = world(items)
    assert.equal(w.run(setStatus('app#1', 'done', { status: 'backlog' })).error?.status, 400)
    assert.equal(w.run(setStatus('app#1', 'done', { status: 'backlog' })).error?.status, 400)
  })

  it('keeps a task in no one\'s hands out of In Progress', () => {
    const w = world(items)
    assert.equal(w.run(setStatus('app#3', 'inProgress', { status: 'backlog' })).error?.status, 400)
    assert.deepEqual(w.written, [])
  })

  it('passes the guard of scrum board take: the limit, and a blocked task', () => {
    const full = world(items)
    const answer = full.run(setStatus('app#1', 'inProgress', inNext), { config: { ...config, wipLimit: 1 } })
    assert.deepEqual([answer.error?.status, full.written], [400, []])
    assert.match(answer.error?.message ?? '', /limit of 1/)
    const blocked = world([own(1, { status: 'Next', assignee: 'SWE1', reason: 'Needs decision', since: '2026-10-01' })])
    assert.equal(blocked.run(setStatus('app#1', 'inProgress', inNext)).error?.status, 400)
    const free = world(items)
    assert.deepEqual(free.run(setStatus('app#1', 'inProgress', inNext)), { result: {} })
    assert.equal(free.item(1).status, 'In Progress')
  })
})

describe('who and what a decision may change', () => {
  it('is 404 for what tickets does not offer and for a decider that is not the owner, and 400 for a closed task', () => {
    const w = world(items)
    for (const target of ['app#99', 'app#6', 'app#7', 'app#8']) assert.equal(w.run(setStatus(target, 'done', { status: 'backlog' })).error?.status, 404, target)
    assert.equal(w.run(setStatus('app#1', 'done', inNext, { byParticipant: 'SWE1' })).error?.status, 404)
    assert.equal(w.run(setStatus('app#4', 'next', { status: 'done' })).error?.status, 400)
    assert.deepEqual(w.written, [])
  })

  it('is refused without the node\'s proof where the team requires one', () => {
    const w = world(items)
    const proved = { ...config, runtime: { ...config.runtime, nodeProof: { mode: 'require' as const, keys: ['none'] } } }
    assert.equal(w.run(setStatus('app#1', 'done', inNext), { config: proved }).error?.status, 403)
    assert.equal(w.run(assign('app#1', 'SWE2', inNext), { config: proved }).error?.status, 403)
    assert.deepEqual(w.written, [])
  })

  it('is a 503 that keeps nothing when the board cannot be written, so that it is sent again', () => {
    const w = world(items)
    assert.equal(w.run(setStatus('app#1', 'backlog', inNext), { fail: 'setStatus' }).error?.status, 503)
    assert.deepEqual(w.run(setStatus('app#1', 'backlog', inNext)), { result: {} })
    assert.deepEqual(w.written, ['status 1 Backlog'])
  })
})

describe('assign', () => {
  it('gives a free task to a member and reads the board once more to see that it kept the name', () => {
    const w = world(items)
    assert.deepEqual(w.run(assign('app#3', 'SWE2', { status: 'backlog' })), { result: {} })
    assert.deepEqual([w.written, w.reads(), w.item(3).assignee], [['assign 3 SWE2'], 2, 'SWE2'])
  })

  it('refuses a name the team does not give work to, and one the field has no option for', () => {
    const w = world(items)
    assert.equal(w.run(assign('app#3', 'mallory', { status: 'backlog' })).error?.status, 400)
    assert.deepEqual(w.written, [])
    const answer = w.run(assign('app#3', 'SWE2', { status: 'backlog' }), { unknown: ['SWE2'] })
    assert.equal(answer.error?.status, 400)
    assert.match(answer.error?.message ?? '', /no option of that name/)
    assert.equal(w.item(3).assignee, null)
  })

  it('sets a task in progress to Next first, for another and for no one', () => {
    for (const [name, written] of [['SWE2', 'assign 2 SWE2'], [null, 'assign 2 None']] as const) {
      const w = world(items)
      assert.deepEqual(w.run(assign('app#2', name, doing)), { result: {} })
      assert.deepEqual(w.written, ['status 2 Next', written])
      assert.deepEqual([w.item(2).status, w.item(2).assignee], ['Next', name])
    }
  })

  it('finishes a change that stopped after the Status, while the board says what that write left', () => {
    const w = world(items)
    assert.equal(w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' }).error?.status, 503)
    assert.deepEqual([w.item(2).status, w.item(2).assignee], ['Next', 'SWE1'])
    assert.deepEqual(w.run(assign('app#2', 'SWE2', doing)), { result: {} })
    assert.deepEqual([w.item(2).status, w.item(2).assignee], ['Next', 'SWE2'])
  })

  it('leaves a task where it is when it went to a third agent before the retry', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    w.move(2, { assignee: 'SWE3' })
    assert.equal(w.run(assign('app#2', 'SWE2', doing)).error?.status, 400)
    assert.equal(w.item(2).assignee, 'SWE3')
  })

  it('does not finish a half-done change on a task whose Status has moved on', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    w.move(2, { status: 'Release' })
    assert.equal(w.run(assign('app#2', 'SWE2', doing)).error?.status, 400)
    assert.equal(w.item(2).assignee, 'SWE1')
  })

  it('finishes a half-done change also where no agent of the team held the task', () => {
    for (const assignee of [null, 'bob']) {
      const w = world([own(2, { status: 'In Progress', assignee })])
      const seen = assignee === null ? { status: 'inProgress' } : { status: 'inProgress', assignee }
      w.run(assign('app#2', 'SWE2', seen), { fail: 'assign' })
      assert.deepEqual(w.run(assign('app#2', 'SWE2', seen)), { result: {} })
      assert.deepEqual([w.item(2).status, w.item(2).assignee], ['Next', 'SWE2'])
    }
  })

  it('does not take a Status moved to Next for a write of its own where the task was not in progress', () => {
    const w = world([own(2, { status: 'Release', assignee: 'SWE1' })])
    const seen = { status: 'release', assignee: 'SWE1' }
    w.run(assign('app#2', 'SWE2', seen), { fail: 'assign' })
    w.move(2, { status: 'Next' })
    assert.equal(w.run(assign('app#2', 'SWE2', seen)).error?.status, 400)
    assert.equal(w.item(2).assignee, 'SWE1')
  })

  it('does not take the half-done state for another decision', () => {
    const w = world(items)
    w.run(assign('app#2', 'SWE2', doing), { fail: 'assign' })
    assert.equal(w.run(assign('app#2', 'SWE2', doing, { id: ID2 })).error?.status, 400)
    assert.equal(w.run(assign('app#2', 'SWE2', { status: 'next', assignee: 'SWE1' }, { id: ID })).result !== undefined, true)
  })
})
