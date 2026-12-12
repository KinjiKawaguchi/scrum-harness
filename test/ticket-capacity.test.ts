import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Config } from '../src/config.ts'
import { evaluateCapacity, nextCapacity, readCapacity, type Capacity, type Observation } from '../src/tickets/capacity.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { NOW } from './helpers.ts'

const raw = { worktrees: '/w', repos: { app: '/r' }, agent: 'AppWorker' }
const ticket = (dispatch: object = { machine: 'box', as: 'Alice' }) => parseTicket({ ...raw, dispatch })
const configOf = (dispatch?: object) => ({ ownerLabel: 'the owner', launch: { tmuxSession: 't', members: {}, defaults: {}, ticket: ticket(dispatch) } }) as unknown as Config
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
const seen = (extra: Partial<Observation> = {}): Observation => ({ machine: 'box', startable: 3, working: 2, capacity: 6, why: null, hasStarted: false, ...extra })

describe('the capacity record', () => {
  it('starts counting when tickets could start and there is room, and keeps the first time while it goes on', () => {
    const first = nextCapacity(null, seen(), NOW)
    assert.equal(first.since, NOW.toISOString())
    const later = nextCapacity(first, seen({ why: 'a limit' }), at(10))
    assert.equal(later.since, NOW.toISOString())
    assert.equal(later.why, 'a limit')
    assert.equal(later.at, at(10).toISOString())
  })

  it('counts from the last start, so that a machine that fills up one session at a time is not stalled', () => {
    const first = nextCapacity(null, seen(), NOW)
    assert.equal(nextCapacity(first, seen({ hasStarted: true, working: 3 }), at(5)).since, at(5).toISOString())
  })

  it('does not count while nothing is ready, the machine is full, or the team has no room', () => {
    const stalled = nextCapacity(null, seen(), NOW)
    assert.equal(nextCapacity(stalled, seen({ startable: 0 }), at(5)).since, null)
    assert.equal(nextCapacity(stalled, seen({ working: 6 }), at(5)).since, null)
    assert.equal(nextCapacity(null, seen({ startable: 0 }), NOW).since, null)
  })

  it('is read back, and is null when the file is not as written', () => {
    assert.equal(readCapacity('/nonexistent/path.json'), null)
  })
})

describe('M-TICKET-STALLED', () => {
  const record = (minutes: number, extra: Partial<Capacity> = {}): Capacity => ({ at: NOW.toISOString(), machine: 'box', since: new Date(NOW.getTime() - minutes * 60_000).toISOString(), startable: 3, working: 2, capacity: 6, why: '4000 MiB of disk is free at /var/tmp (launch.ticket.dispatch.minFreeDiskMB is 10240)', ...extra })

  it('is a finding for the lead after 30 minutes, with the reason, and not before', () => {
    assert.equal(evaluateCapacity(record(29), configOf(), NOW).findings.length, 0)
    const found = evaluateCapacity(record(31), configOf(), NOW).findings
    assert.equal(found.length, 1)
    assert.equal(found[0]?.rule, 'M-TICKET-STALLED')
    assert.equal(found[0]?.severity, 'high')
    assert.match(found[0]?.message ?? '', /3 tickets ready and 2 of 6 sessions working on box, with no session started for 31 min: 4000 MiB of disk is free at \/var\/tmp/)
  })

  it('says the dispatch may not be running when nothing held a start back', () => {
    assert.match(evaluateCapacity(record(40, { why: null }), configOf(), NOW).findings[0]?.message ?? '', /the dispatch may not be running/)
  })

  it('reaches the owner after an hour, as one notice for the machine a day', () => {
    assert.equal(evaluateCapacity(record(59), configOf(), NOW).owner.length, 0)
    const told = evaluateCapacity(record(61), configOf(), NOW).owner
    assert.equal(told.length, 1)
    assert.equal(told[0]?.throttle?.key, 'ticket-stalled:box')
    assert.match(told[0]?.owner?.line ?? '', /3 ready tickets wait on box for 1 h 1 min|3 ready tickets wait on box for 61 min/)
  })

  it('follows the minutes the team sets, and refuses an owner time before the lead time', () => {
    const config = configOf({ machine: 'box', as: 'Alice', stallLeadMinutes: 10, stallOwnerMinutes: 20 })
    assert.equal(evaluateCapacity(record(11), config, NOW).findings.length, 1)
    assert.equal(evaluateCapacity(record(21), config, NOW).owner.length, 1)
    assert.equal(ticket({ machine: 'box', as: 'Alice', stallLeadMinutes: 30, stallOwnerMinutes: 10 }), null)
    assert.equal(ticket({ machine: 'box', as: 'Alice', stallLeadMinutes: 0 }), null)
  })

  it('is silent when the record is not stalled, is stale, or the team does not dispatch', () => {
    assert.deepEqual(evaluateCapacity(record(90, { since: null }), configOf(), NOW), { findings: [], owner: [] })
    assert.deepEqual(evaluateCapacity(record(90, { at: new Date(NOW.getTime() - 25 * 60_000).toISOString() }), configOf(), NOW), { findings: [], owner: [] })
    assert.deepEqual(evaluateCapacity(record(90), { ...configOf(), launch: undefined } as Config, NOW), { findings: [], owner: [] })
    assert.deepEqual(evaluateCapacity(null, configOf(), NOW), { findings: [], owner: [] })
  })
})
