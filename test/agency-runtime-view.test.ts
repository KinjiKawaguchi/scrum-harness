import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { answer, close, parseNewRequest, reply } from '../src/requests/model.ts'
import { writeRequest } from '../src/requests/store.ts'
import type { OwnerRequest } from '../src/requests/types.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import type { TeamView } from '../src/agency-runtime/types.ts'
import { teamViewProblem } from '../src/agency-runtime/validate.ts'
import { paths, type Paths } from '../src/store.ts'
import { keysOf, sample, sampleKeys } from './agency-runtime-fixture.ts'
import { board, config, sessions, statuses } from './agency-runtime-board.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'

let p: Paths
let refreshes = 0

const deps = (overrides: Partial<RuntimeDeps> = {}): RuntimeDeps => ({
  p,
  config,
  now: NOW,
  ports: { ...fakePorts(), sessions: { find: () => ({ name: null, pid: null }), signals: () => sessions } },
  spawnRefresh: () => {
    refreshes += 1
  },
  spawnUsageIndex: () => undefined,
  ...overrides,
})

const request = (op: string, extra: object = {}): string => JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op, ...extra })

function view(overrides: Partial<RuntimeDeps> = {}, extra: object = {}): TeamView {
  const output = runRuntime(request('view', extra), deps(overrides))
  assert.equal(output.exitCode, 0, output.stdout)
  return (JSON.parse(output.stdout) as { result: TeamView }).result
}

beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-runtime-view-')))
  refreshes = 0
  saveSnapshot(p, board())
})

describe('agency-runtime/1 view', () => {
  it('produces a TeamView that deserializes like the shared sample', () => {
    const result = view()
    assert.equal(teamViewProblem(result), null)
    assert.equal(teamViewProblem(sample()), null)
  })

  it('uses only keys that the shared sample also uses', () => {
    const known = sampleKeys()
    const unknown = [...keysOf(view())].filter((key) => !known.has(key))
    assert.deepEqual(unknown, [])
  })

  it('names the team after the request, and the time after the board', () => {
    const result = view()
    assert.deepEqual([result.org, result.team, result.label], ['acme', 'app', 'app'])
    assert.equal(result.generatedAt, board().fetchedAt)
    assert.equal(view({ config: { ...config, runtime: { label: 'App' } } }).label, 'App')
  })

  it('reports the lead, the members, and the owner', () => {
    const people = view().people
    assert.deepEqual(people.map((one) => [one.id, one.role, one.kind, one.state]), [
      ['TechLead', 'lead', 'agent', 'working'],
      ['SWE1', 'member', 'agent', 'working'],
      ['SWE2', 'member', 'agent', 'idle'],
      ['SWE3', 'member', 'agent', 'away'],
      ['owner', 'member', 'human', 'unknown'],
    ])
  })

  it('reports each participant once when the lead is also listed in members', () => {
    const lead = config.techlead
    const people = view({ config: { ...config, members: [lead, ...config.members] } }).people
    assert.deepEqual(people.map((one) => one.id), [...new Set(people.map((one) => one.id))])
    assert.equal(people.filter((one) => one.id === lead).length, 1)
  })

  it('reports a permission prompt as working, waiting on the owner', () => {
    const swe1 = view().people.find((one) => one.id === 'SWE1')
    assert.deepEqual(swe1?.waitingOn, { kind: 'person', person: 'owner' })
    assert.match(swe1?.status ?? '', /^Permission prompt/)
    assert.deepEqual(swe1?.holding, ['app#12'])
  })

  it('reports a long idle member as waiting on the lead, with the idle time and the Next count', () => {
    const swe2 = view().people.find((one) => one.id === 'SWE2')
    assert.deepEqual(swe2?.waitingOn, { kind: 'lead' })
    assert.equal(swe2?.status, 'Idle for 30 minutes; 1 in Next')
    assert.deepEqual(swe2?.holding, ['app#15'])
  })

  it('does not make a short idle wait on the lead', () => {
    const shortIdle = { ...fakePorts().sessions, signals: () => sessions.map((one) => (one.name === 'SWE2' ? { ...one, since: NOW.toISOString(), updatedAt: NOW.toISOString() } : one)) }
    const swe2 = view({ ports: { ...fakePorts(), sessions: shortIdle } }).people.find((one) => one.id === 'SWE2')
    assert.equal(swe2?.waitingOn, undefined)
  })

  it('reports a member without a session as away, with no start time', () => {
    const swe3 = view().people.find((one) => one.id === 'SWE3')
    assert.deepEqual([swe3?.state, swe3?.since, swe3?.status], ['away', undefined, 'No live session'])
  })

  it('lists no request for an item blocked on a decision', () => {
    const { requests, people } = view()
    assert.deepEqual(requests, [])
    assert.equal(people.at(-1)?.status, 'No requests are waiting for an answer')
  })

  it('lists open issues as work, without parents, closed items, outside authors, and unknown statuses', () => {
    const refs = view().work.map((item) => item.ref)
    assert.deepEqual(refs.toSorted(), ['app#11', 'app#12', 'app#14', 'app#15', 'app#16'])
  })

  it('maps statuses, assignees, parents, and whole-number points', () => {
    const byRef = Object.fromEntries(view().work.map((item) => [item.ref, item]))
    assert.deepEqual(byRef['app#12'], { ref: 'app#12', title: 'Store sessions', status: 'inProgress', assignee: 'SWE1', epic: 'app#100', parents: [{ ref: 'app#100', title: 'Persistent sessions', status: 'inProgress' }], points: 3 })
    assert.equal(byRef['app#11']?.status, 'release')
    assert.equal(byRef['app#16']?.points, undefined)
  })

  it('maps blocked reasons: a decision, a configured name, an unlisted name, and a missing start date', () => {
    const byRef = Object.fromEntries(view().work.map((item) => [item.ref, item]))
    assert.deepEqual(byRef['app#14']?.blocked, { reason: 'needsDecision', since: '2026-10-07' })
    assert.deepEqual(byRef['app#15']?.blocked, { reason: 'waitingOnPrevious', since: '2026-10-08' })
    assert.deepEqual(byRef['app#16']?.blocked, { reason: 'external', since: '2026-10-08' })
    assert.equal(byRef['app#12']?.blocked, undefined)
  })

  it('counts an epic from its children, without a forecast', () => {
    const [epic, ...rest] = view().epics
    assert.equal(rest.length, 0)
    assert.deepEqual(epic, {
      ref: 'app#100',
      title: 'Persistent sessions',
      total: 4,
      done: 1,
      doing: 1,
      remainingPoints: 5,
      blocked: [
        { reason: 'needsDecision', count: 1 },
        { reason: 'waitingOnPrevious', count: 1 },
      ],
      basis: 'No forecast: this harness does not compute throughput',
    })
  })

  it('leaves an epic out once all its children are finished', () => {
    const finished = { ...board(), items: board().items.map((item) => (item.epic === 'app#100' ? { ...item, status: statuses.done } : item)) }
    saveSnapshot(p, finished)
    assert.deepEqual(view().epics, [])
  })
})

describe('agency-runtime/1 view and the board', () => {
  it('starts a refresh and refuses while there is no board yet', () => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-runtime-empty-')))
    const output = runRuntime(request('view'), deps())
    assert.equal(output.exitCode, 1)
    assert.equal((JSON.parse(output.stdout) as { error: { status: number } }).error.status, 503)
    assert.equal(refreshes, 1)
  })

  it('answers from a stale board and starts a refresh in the background', () => {
    saveSnapshot(p, board(new Date(NOW.getTime() - 60 * 60_000)))
    assert.equal(view().work.length, 5)
    assert.equal(refreshes, 1)
  })

  it('does not start a refresh while the board is fresh', () => {
    view()
    assert.equal(refreshes, 0)
  })

  it('refuses with a 503 when the board cannot be turned into a view', () => {
    saveSnapshot(p, { ...board(), fetchedAt: 'not a time' })
    const output = runRuntime(request('view'), deps())
    assert.equal(output.exitCode, 1)
    assert.equal((JSON.parse(output.stdout) as { error: { status: number } }).error.status, 503)
  })
})

describe('agency-runtime/1 view: requests the team filed', () => {
  const file = (id: string, raw: object, at: Date = new Date(NOW.getTime() - 3_600_000)): OwnerRequest => {
    const result = parseNewRequest(raw, 'TechLead', at, id)
    if (!result.ok) throw new Error(result.message)
    writeRequest(p, result.value)
    return result.value
  }
  const approve = [{ key: 'a', text: 'Approve', isRecommended: true, detail: 'Two weeks, then review' }, { key: 'b', text: 'Decline' }]

  it('reports a question waiting for the owner, with options that always say whether they are recommended', () => {
    file('r-20261008-050000-q1q1', { title: 'Which database?', context: 'Both pass the load test.', options: [{ key: 'a', text: 'SQLite', isRecommended: true }, { key: 'b', text: 'PostgreSQL' }], issue: 'app#12', blocks: ['SWE1', 'app#12'], to: 'TechLead' })
    const request = view().requests.find((one) => one.id === 'r-20261008-050000-q1q1')
    assert.deepEqual(request, {
      id: 'r-20261008-050000-q1q1',
      kind: 'question',
      title: 'Which database?',
      context: 'Both pass the load test.',
      from: 'TechLead',
      to: 'TechLead',
      createdAt: '2026-10-08T05:00:00.000Z',
      issue: 'app#12',
      blocks: ['SWE1', 'app#12'],
      options: [{ key: 'a', text: 'SQLite', isRecommended: true }, { key: 'b', text: 'PostgreSQL', isRecommended: false }],
      answerWith: { kind: 'answer', target: 'r-20261008-050000-q1q1' },
    })
  })

  it('reports a proposal with its document and the detail of each option', () => {
    file('r-20261008-051000-p1p1', { title: 'Add a frontend agent', kind: 'proposal', document: '## Proposal\n\nAdd one agent.', options: approve })
    const request = view().requests.find((one) => one.id === 'r-20261008-051000-p1p1')
    assert.equal(request?.kind, 'proposal')
    assert.equal(request?.document, '## Proposal\n\nAdd one agent.')
    assert.equal(request?.options[0]?.detail, 'Two weeks, then review')
    assert.equal(request?.options[1]?.detail, undefined)
  })

  it('shows the earlier messages as the thread, oldest first, once an answered request is reopened by a reply', () => {
    const base = file('r-20261008-052000-t1t1', { title: 'Which database?', options: [{ key: 'a', text: 'SQLite' }, { key: 'b', text: 'PostgreSQL' }] })
    const asked = answer(base, { text: 'What does the load test cover?' }, new Date('2026-10-08T05:10:00Z'), 'alice', 'owner')
    writeRequest(p, reply(asked, 'TechLead', 'Ten times the traffic.', new Date('2026-10-08T05:20:00Z')))
    const request = view().requests.find((one) => one.id === base.id)
    assert.deepEqual(request?.thread, [
      { from: 'owner', text: 'What does the load test cover?', by: 'alice', at: '2026-10-08T05:10:00.000Z' },
      { from: 'TechLead', text: 'Ten times the traffic.', at: '2026-10-08T05:20:00.000Z' },
    ])
  })

  describe('the requests of the team\'s turn (`teamTurn`)', () => {
    const waiting = () => file('r-20261008-060000-w1w1', { title: 'Waiting question', blocks: ['SWE1'] }, new Date('2026-10-08T06:00:00Z'))
    const answered = () => {
      const base = file('r-20261008-061000-a1a1', { title: 'Answered question', blocks: ['SWE2'], options: [{ key: 'a', text: 'Yes' }, { key: 'b', text: 'No' }] }, new Date('2026-10-08T06:10:00Z'))
      const done = answer(base, { text: 'Which one is cheaper?' }, new Date('2026-10-08T06:20:00Z'), 'alice', 'owner')
      writeRequest(p, done)
      return done
    }
    const ids = (teamView: TeamView) => teamView.requests.filter((one) => one.id.startsWith('r-')).map((one) => one.id)

    it('lists an answered request, with its thread and the team\'s turn, only when the node asks', () => {
      waiting()
      answered()
      assert.deepEqual(ids(view()), ['r-20261008-060000-w1w1'])
      assert.deepEqual(ids(view({}, { teamTurn: false })), ['r-20261008-060000-w1w1'])
      const both = view({}, { teamTurn: true })
      assert.deepEqual(ids(both), ['r-20261008-061000-a1a1', 'r-20261008-060000-w1w1'])
      const found = both.requests.find((one) => one.id === 'r-20261008-061000-a1a1')
      assert.equal(found?.waiting, 'team')
      assert.deepEqual(found?.thread?.map((one) => [one.from, one.text, one.choice]), [['owner', 'Which one is cheaper?', undefined]])
    })

    it('leaves `waiting` out for a request that waits for the addressee, as every earlier view is read', () => {
      waiting()
      answered()
      assert.equal('waiting' in (view({}, { teamTurn: true }).requests.find((one) => one.id === 'r-20261008-060000-w1w1') ?? {}), false)
      assert.equal(keysOf(view()).has('waiting'), false)
    })

    it('does not list a closed request, whichever turn it was in', () => {
      const done = answered()
      writeRequest(p, close(done, 'done', NOW))
      assert.deepEqual(ids(view({}, { teamTurn: true })), [])
    })

    it('does not change who waits for whom: an answered request blocks nobody and is not counted for the owner', () => {
      waiting()
      answered()
      const plain = view()
      const both = view({}, { teamTurn: true })
      assert.deepEqual(both.people, plain.people)
      assert.equal(both.people.find((one) => one.id === 'SWE1')?.waitingOn?.kind, 'person')
      assert.notEqual(both.people.find((one) => one.id === 'SWE2')?.waitingOn?.kind, 'person')
      assert.match(both.people.find((one) => one.kind === 'human')?.status ?? '', /^1 request is waiting for an answer$/)
    })

    it('puts a reply that gives the turn back to the owner into the plain view again, and passes the view check either way', () => {
      const done = answered()
      writeRequest(p, reply(done, 'TechLead', 'SQLite: no server to run.', new Date('2026-10-08T06:30:00Z')))
      assert.deepEqual(ids(view()), ['r-20261008-061000-a1a1'])
      assert.equal(view({}, { teamTurn: true }).requests.find((one) => one.id === done.id)?.waiting, undefined)
      assert.equal(teamViewProblem(view({}, { teamTurn: true })), null)
    })

    it('drops a request from the view, for the agent that asks for the team\'s turn too, once its author closes it with the close op', () => {
      const done = answered()
      waiting()
      assert.deepEqual(ids(view({}, { teamTurn: true })), ['r-20261008-061000-a1a1', 'r-20261008-060000-w1w1'])
      const closed = runRuntime(request('close', { request: done.id, from: 'TechLead', note: 'Used SQLite.' }), deps())
      assert.equal(closed.exitCode, 0, closed.stdout)
      assert.deepEqual(ids(view({}, { teamTurn: true })), ['r-20261008-060000-w1w1'])
      assert.deepEqual(ids(view()), ['r-20261008-060000-w1w1'])
    })

    it('keeps a request in the view when the close op is refused because it still waits for an answer', () => {
      const open = waiting()
      const refused = runRuntime(request('close', { request: open.id, from: 'TechLead' }), deps())
      assert.equal(refused.exitCode, 1)
      assert.deepEqual(ids(view({}, { teamTurn: true })), ['r-20261008-060000-w1w1'])
    })

    it('refuses a teamTurn that is not true or false (400)', () => {
      for (const teamTurn of ['yes', 1, null, []]) assert.equal(runRuntime(request('view', { teamTurn }), deps()).exitCode, 1, JSON.stringify(teamTurn))
    })
  })

  it('does not show a stored message that claims to be the owner\'s without a recorded decider as the owner\'s', () => {
    const base = file('r-20261008-052500-f1f1', { title: 'Which database?' })
    writeRequest(p, { ...base, messages: [{ from: 'owner', text: 'Approved.', at: '2026-10-08T05:10:00.000Z' }] })
    assert.deepEqual(view().requests.find((one) => one.id === base.id)?.thread?.map((one) => one.from), ['unverified'])
  })

  it('does not report a request that was answered, or closed', () => {
    const answered = file('r-20261008-053000-a1a1', { title: 'Answered' })
    writeRequest(p, answer(answered, { text: 'Yes' }, NOW, 'alice', 'owner'))
    const closed = file('r-20261008-054000-c1c1', { title: 'Closed' })
    writeRequest(p, close(closed, '', NOW))
    assert.deepEqual(view().requests.map((one) => one.id), [])
  })

  it('lists the team requests only, once, with or without a team filter, though an item is blocked on a decision', () => {
    file('r-20261008-050000-q1q1', { title: 'Which database?', issue: 'app#14' })
    const filtered = { ...config, team: { field: 'Team', value: 'app', adoptsUnassigned: false } }
    for (const withConfig of [config, filtered]) {
      const result = view({ config: withConfig })
      assert.deepEqual(result.requests.map((one) => [one.kind, one.issue]), [['question', 'app#14']])
      assert.equal(result.people.at(-1)?.status, '1 request is waiting for an answer')
    }
  })

  it('lists nothing for items blocked on a decision, with or without a team filter, when the team filed no request', () => {
    const filtered = { ...config, team: { field: 'Team', value: 'app', adoptsUnassigned: false } }
    assert.deepEqual([view({ config }).requests, view({ config: filtered }).requests], [[], []])
  })

  it('reports a member who blocks a request as waiting on the owner, with the question', () => {
    file('r-20261008-050000-q1q1', { title: 'Which database?', blocks: ['SWE2'] })
    const swe2 = view().people.find((one) => one.id === 'SWE2')
    assert.deepEqual([swe2?.state, swe2?.waitingOn, swe2?.status], ['idle', { kind: 'person', person: 'owner' }, 'Waiting on the owner: Which database?'])
  })

  it('still passes the TeamView check and uses only keys of the shared sample', () => {
    file('r-20261008-050000-q1q1', { title: 'Which database?', to: 'TechLead', issue: 'app#12', options: approve })
    file('r-20261008-051000-p1p1', { title: 'Add a frontend agent', kind: 'proposal', document: '## Plan', options: approve })
    const result = view()
    assert.equal(teamViewProblem(result), null)
    const known = sampleKeys()
    assert.deepEqual([...keysOf(result)].filter((key) => !known.has(key)), [])
  })
})
