import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { readOrg } from '../src/members/org-check.ts'
import { addresseeCheckOf } from '../src/requests/address.ts'
import { requestCommand } from '../src/requests/command.ts'
import { parseNewRequest } from '../src/requests/model.ts'
import { lintRemovedAgents } from '../src/requests/removed-agents.ts'
import { readRequest, writeRequest } from '../src/requests/store.ts'
import type { OwnerRequest } from '../src/requests/types.ts'
import { paths } from '../src/store.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'
import { talkConfig, world } from './talk-fixture.ts'

const parsed = parseConfig({ ...base, techlead: 'Lead', members: ['Alice', 'Bob'] }) as Config

/** A state directory that holds the org definition with the unit `app` and the given agents, and the configuration that pins its root key. */
function kept(agents: readonly string[], unit = 'app') {
  const w = world()
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-removed-state-')))
  const body = { ...w.definition, units: [{ id: 'app', label: 'app' }], agents: agents.map((id) => ({ id, label: id, unit })) }
  writeDefinition(p.talk, 3, w.signedDefinition(body))
  return { p, config: talkConfig(parsed, w) as Config }
}

let counter = 0
/** An open request, filed by `from`, and addressed to `to` when it is given. */
function request(from: string, to?: string, changes: Partial<OwnerRequest> = {}): OwnerRequest {
  counter += 1
  const id = `r-20261204-0200${String(counter).padStart(2, '0')}-abcd`
  const result = parseNewRequest({ title: 'Which way?', context: 'We need to pick.', kind: 'question', ...(to === undefined ? {} : { to }) }, from, NOW, id)
  if (!result.ok) throw new Error(result.message)
  return { ...result.value, ...changes }
}

const found = (requests: readonly OwnerRequest[], state = kept(['lead', 'alice', 'bob'])) => lintRemovedAgents(requests, readOrg(state.p.talk, state.config))

describe('a request held for an agent the org definition does not have', () => {
  it('says nothing when the names are agents of the definition, whatever the case, or the owner and the board', () => {
    assert.deepEqual(found([request('Lead', 'Alice'), request('BOB', 'owner'), request('alice', 'Board')]), [])
  })

  it('names a request filed by an agent that is gone, high, with the request and the agent, and says to close it', () => {
    const [finding, ...rest] = found([request('Gone')])
    assert.deepEqual(rest, [])
    assert.equal(finding?.rule, 'R-AGENT-REMOVED')
    assert.equal(finding?.severity, 'high')
    assert.match(finding?.subject ?? '', /^r-20261204-/)
    assert.match(finding?.message ?? '', /^The request r-\S+ \(Which way\?\) is filed by Gone, who is not an agent of the org definition \(version 3\), so it waits for someone who is gone$/)
    assert.match(finding?.fix ?? '', /^Close it: scrum request close r-\S+ --note "Gone was removed from the org definition"$/)
  })

  it('names a request addressed to an agent that is gone, and says that it can be addressed to another', () => {
    const [finding] = found([request('Lead', 'Gone')])
    assert.match(finding?.message ?? '', /is addressed to Gone, who is not an agent/)
    assert.match(finding?.fix ?? '', /, or address it to another agent of the unit: scrum request address r-\S+ --to <name> --from <you> --reason "<reason>"$/)
  })

  it('gives one finding for each name that is gone, with a key of its own, and none for a request that is closed', () => {
    const both = request('Gone', 'Left')
    const [first, second] = found([both, request('Lead', 'Gone', { closedAt: NOW.toISOString() })])
    assert.equal(first?.subject, second?.subject)
    assert.notEqual(first?.key, second?.key)
    assert.deepEqual([first?.message.includes('filed by Gone'), second?.message.includes('addressed to Left')], [true, true])
    assert.equal(found([request('Lead', 'Gone', { closedAt: NOW.toISOString() })]).length, 0)
  })

  it('says nothing when the definition is not read, or has no agents to say a name is missing from', () => {
    const empty = kept([])
    assert.deepEqual(found([request('Gone')], empty), [])
    assert.deepEqual(lintRemovedAgents([request('Gone')], { kind: 'unread', why: 'nothing is kept' }), [])
  })

  it('reaches the lead through lint, and goes when the request is closed or addressed to an agent', () => {
    const state = kept(['lead', 'alice', 'bob'])
    const gone = request('Lead', 'Gone')
    writeRequest(state.p, gone)
    const rulesOf = (): readonly string[] => lintAll(loadContext(state.p, state.config, NOW, fakePorts().sessions, null)).active.filter((one) => one.rule === 'R-AGENT-REMOVED').map((one) => one.subject)
    assert.deepEqual(rulesOf(), [gone.id])
    assert.match(requestCommand(state.p, ['address', gone.id], { to: 'Alice', from: 'Lead', reason: 'Gone left the org' }, '', NOW, addresseeCheckOf(state.p, state.config)), /-> Alice/)
    assert.deepEqual(rulesOf(), [])
    const second = request('Gone')
    writeRequest(state.p, second)
    assert.deepEqual(rulesOf(), [second.id])
    requestCommand(state.p, ['close', second.id], { note: 'Gone was removed' }, '', NOW)
    assert.deepEqual(rulesOf(), [])
  })
})

describe('scrum request address', () => {
  const setup = () => {
    const state = kept(['lead', 'alice'])
    const original = request('Lead', 'Gone', { waiting: 'team' })
    writeRequest(state.p, original)
    const address = (flags: Record<string, string | true>, check = addresseeCheckOf(state.p, state.config)) => requestCommand(state.p, ['address', original.id], flags, '', NOW, check)
    return { state, original, address }
  }

  it('changes only the addressee, and leaves one message in the thread with who, to whom, from whom, and why', () => {
    const { state, original, address } = setup()
    assert.match(address({ to: 'Alice', from: 'Lead', reason: 'Gone left the org' }), /\[the team's turn\].* - Lead -> Alice$/)
    const after = readRequest(state.p, original.id)!
    assert.deepEqual({ ...after, to: original.to, messages: original.messages }, original)
    assert.equal(after.to, 'Alice')
    assert.deepEqual(after.messages.slice(0, -1), original.messages)
    assert.deepEqual(after.messages.at(-1), { from: 'Lead', text: 'Addressed to Alice, which was Gone: Gone left the org', at: NOW.toISOString() })
  })

  it('refuses without a reason, without --from or --to, and under a name that stands for a person', () => {
    const { state, original, address } = setup()
    const refused: Array<Record<string, string>> = [{ to: 'Alice', from: 'Lead' }, { to: 'Alice', from: 'Lead', reason: '  ' }, { from: 'Lead', reason: 'x' }, { to: 'Alice', reason: 'x' }, { to: 'Alice', from: 'Lead', reason: 'x'.repeat(4001) }]
    for (const flags of refused) assert.match(address(flags), /^pass --to <name>, --from <name> and --reason/)
    assert.match(address({ to: 'Alice', from: 'owner', reason: 'x' }), /--from names the team session that acts/)
    assert.deepEqual(readRequest(state.p, original.id), original)
  })

  it('refuses the owner and the names that stand for a person, the name it is already addressed to, and a name that is not on the team', () => {
    const { state, original, address } = setup()
    for (const to of ['owner', ' OWNER ', 'board', 'unverified']) assert.match(address({ to, from: 'Lead', reason: 'x' }), /is not a member of the team: a request for the owner is filed with/)
    assert.equal(address({ to: 'Gone', from: 'Lead', reason: 'x' }), 'already addressed to Gone')
    assert.match(address({ to: 'Nobody', from: 'Lead', reason: 'x' }), /^not addressed: Nobody is not a member of this team/)
    assert.deepEqual(readRequest(state.p, original.id), original)
  })

  it('refuses a member the org definition does not have as an agent of the unit, since the request would be reported again', () => {
    const { state, original, address } = setup()
    assert.match(address({ to: 'Bob', from: 'Lead', reason: 'x' }), /^not addressed: Bob is not an agent of the org, not of the unit app/)
    assert.deepEqual(readRequest(state.p, original.id), original)
  })

  it('refuses a closed request, and asks nothing of the name when no check is given', () => {
    const { state, original, address } = setup()
    assert.match(address({ to: 'Alice', from: 'Lead', reason: 'x' }, () => null), /-> Alice$/)
    requestCommand(state.p, ['close', original.id], {}, '', NOW)
    assert.match(address({ to: 'Alice', from: 'Lead', reason: 'x' }), /^already closed:/)
    assert.equal(requestCommand(state.p, ['address', 'not-an-id'], {}, '', NOW), 'no such request: not-an-id')
  })

  it('has no configuration to know the team by, and says so', () => {
    const { state } = setup()
    assert.match(addresseeCheckOf(state.p, null)('Alice') ?? '', /^there is no configuration/)
  })
})
