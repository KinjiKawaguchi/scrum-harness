import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withDerivedBlocks } from '../src/board/derived-block.ts'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { AgentMessageOutcome, AgentMessageSend } from '../src/ports/index.ts'
import { readJson } from '../src/store.ts'
import { lintStaffing, noteReadySince, readyUnassigned, staffingWaits, waitHoursOf, type ReadySince } from '../src/team/staffing.ts'
import { tellLeadOfStaffing } from '../src/team/staffing-tell.ts'
import type { MemberState } from '../src/team/types.ts'
import type { OwnerRequest } from '../src/requests/types.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'
import { world as talkWorld } from './talk-fixture.ts'

const KEYS = { agency: '/opt/agency/bin/agency', dir: '/keys' }
const ABOVE = { team: 'agency-dev', name: 'LeadAbove' }

/** A team with an empty roster whose lead runs on another machine: `upperLead` names the lead above it. */
const configOf = (extra: object = {}): Config =>
  parseConfig({
    ...base,
    techlead: 'Lead',
    members: [],
    orgUnit: 'epic-app',
    upperLead: ABOVE,
    runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'alice', org: 'acme', team: 'epic-app' } },
    ...extra,
    launch: { tmuxSession: 'team', members: { Lead: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: KEYS } } } },
  }) as Config

const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString()
const ready = (number: number, overrides: Partial<BoardItem> = {}): BoardItem => issue(number, { status: 'Next', priority: 'high', ...overrides })
const seen = (...refs: readonly string[]) => (hours: number): ReadySince => Object.fromEntries(refs.map((ref) => [ref, hoursAgo(hours)]))
const idle = (name: string): MemberState => ({ name, state: 'idle', since: hoursAgo(2) })
const busy = (name: string): MemberState => ({ name, state: 'busy', since: hoursAgo(2) })

describe('the lead is told to add members when ready work waits and no member is idle', () => {
  it('names the team, the issue and the wait once ready, prioritized work has waited staffing.waitHours with an empty roster', () => {
    const config = configOf()
    const board = snapshot([ready(12)])
    assert.deepEqual(lintStaffing(board, [], config, seen('app#12')(23), NOW), [])
    const [finding] = lintStaffing(board, [], config, seen('app#12')(26), NOW)
    assert.equal(finding?.rule, 'T-NEEDS-MEMBERS')
    assert.equal(finding?.subject, 'epic-app')
    assert.match(finding?.message ?? '', /^Add members to epic-app: 1 ready, prioritized issue has waited unassigned for 24 hours or more and no member of the team is idle: app#12 \[high\] \(26 h\)\./)
  })

  it('uses staffing.waitHours, 24 hours when it is absent, and is off at 0', () => {
    assert.equal(waitHoursOf(configOf()), 24)
    assert.equal(waitHoursOf(configOf({ staffing: { waitHours: 48 } })), 48)
    assert.equal(waitHoursOf(configOf({ staffing: { waitHours: -1 } })), 24)
    const board = snapshot([ready(12)])
    assert.equal(lintStaffing(board, [], configOf({ staffing: { waitHours: 48 } }), seen('app#12')(30), NOW).length, 0)
    assert.equal(lintStaffing(board, [], configOf({ staffing: { waitHours: 48 } }), seen('app#12')(50), NOW).length, 1)
    assert.equal(lintStaffing(board, [], configOf({ staffing: { waitHours: 0 } }), seen('app#12')(500), NOW).length, 0)
  })

  it('says nothing while a member of the team is idle, and speaks when the members are all busy', () => {
    const config = configOf({ members: ['Alice', 'Bob'] })
    const board = snapshot([ready(12)])
    assert.equal(staffingWaits(board, [busy('Alice'), idle('Bob')], config, seen('app#12')(30), NOW).length, 0)
    assert.equal(staffingWaits(board, [busy('Alice'), busy('Bob')], config, seen('app#12')(30), NOW).length, 1)
    assert.equal(staffingWaits(board, [busy('Alice'), { name: 'Lead', state: 'idle', since: hoursAgo(2) }], config, seen('app#12')(30), NOW).length, 1)
  })

  it('leaves out work that is not ready: blocked, unprioritized, deferred, assigned, an epic, or not in Next', () => {
    const requests: OwnerRequest[] = [{ id: 'r-1', title: 't', context: '', kind: 'question', from: 'Lead', createdAt: hoursAgo(30), blocks: ['app#13'], options: [], waiting: 'owner', messages: [] }]
    const config = configOf()
    const board = withDerivedBlocks(
      snapshot([ready(12), ready(13), ready(14, { priority: null }), ready(15, { priority: 'deferred' }), ready(16, { assignee: 'Alice' }), ready(17, { subIssues: 3 }), ready(18, { status: 'Backlog' }), ready(19, { reason: 'Waiting on previous' })]),
      requests,
      config,
    )
    assert.deepEqual(readyUnassigned(board, config).map((item) => item.number), [12])
  })

  it('keeps when an issue was first seen ready, drops it when it is not ready any more, and adds a new one at the time of the read', () => {
    const config = configOf()
    const first = noteReadySince({}, snapshot([ready(12)]), config, new Date(NOW.getTime() - 5 * 3_600_000))
    assert.deepEqual(first, { 'app#12': hoursAgo(5) })
    assert.equal(noteReadySince(first, snapshot([ready(12)]), config, NOW), first)
    assert.deepEqual(noteReadySince(first, snapshot([ready(12), ready(13)]), config, NOW), { 'app#12': hoursAgo(5), 'app#13': NOW.toISOString() })
    assert.deepEqual(noteReadySince(first, snapshot([ready(12, { assignee: 'Alice' })]), config, NOW), {})
  })
})

describe('the lead above is told by agent message, so that a lead on another machine learns of it', () => {
  const world = (answers: readonly AgentMessageOutcome[] = []) => {
    const path = join(mkdtempSync(join(tmpdir(), 'scrum-staffing-')), 'staffing-told.json')
    const sent: AgentMessageSend[] = []
    const ports = fakePorts({ agentMessages: { send: (message) => (sent.push(message), answers[sent.length - 1] ?? { kind: 'taken', id: 'm1', state: 'delivered' }) } })
    return { path, sent, ports }
  }
  const board = snapshot([ready(12)])

  it('sends one message as the team Worker to the lead above with the team, the issues and how long they waited', () => {
    const w = world()
    const line = tellLeadOfStaffing(configOf(), w.ports, w.path, [], board, seen('app#12')(30), NOW, 'box-1')
    assert.match(line ?? '', /^1 ready issue waits with no member idle: LeadAbove of agency-dev is told to add members, by agent message$/)
    const [sent] = w.sent
    assert.deepEqual([sent?.toTeam, sent?.to], ['agency-dev', 'LeadAbove'])
    assert.match(sent?.text ?? '', /^Add members to epic-app: 1 ready, prioritized issue has waited unassigned for 24 hours or more and no member of the team is idle: app#12 \[high\] \(30 h\)\./)
    assert.equal(typeof readJson<{ toldAt?: string }>(w.path, {}).toldAt, 'string')
  })

  it('tells once while the wait goes on, again after another waitHours, and at once for the next wait', () => {
    const w = world()
    const config = configOf()
    tellLeadOfStaffing(config, w.ports, w.path, [], board, seen('app#12')(30), NOW, 'box-1')
    assert.equal(tellLeadOfStaffing(config, w.ports, w.path, [], board, seen('app#12')(31), new Date(NOW.getTime() + 3_600_000), 'box-1'), null)
    assert.equal(w.sent.length, 1)
    tellLeadOfStaffing(config, w.ports, w.path, [], board, seen('app#12')(55), new Date(NOW.getTime() + 25 * 3_600_000), 'box-1')
    assert.equal(w.sent.length, 2)
    assert.equal(tellLeadOfStaffing(configOf({ members: ['Alice'] }), w.ports, w.path, [idle('Alice')], board, seen('app#12')(80), new Date(NOW.getTime() + 50 * 3_600_000), 'box-1'), null)
    assert.equal(readJson(w.path, 'gone'), null)
    tellLeadOfStaffing(config, w.ports, w.path, [], board, seen('app#12')(30), NOW, 'box-1')
    assert.equal(w.sent.length, 3)
  })

  it('sends nothing before the wait, when the finding is off, or when no lead above is named', () => {
    const w = world()
    assert.equal(tellLeadOfStaffing(configOf(), w.ports, w.path, [], board, seen('app#12')(5), NOW, 'box-1'), null)
    assert.equal(tellLeadOfStaffing(configOf({ staffing: { waitHours: 0 } }), w.ports, w.path, [], board, seen('app#12')(500), NOW, 'box-1'), null)
    const { upperLead: _unused, ...withoutLead } = { ...(configOf() as object), upperLead: undefined } as Record<string, unknown>
    assert.equal(tellLeadOfStaffing(withoutLead as unknown as Config, w.ports, w.path, [], board, seen('app#12')(30), NOW, 'box-1'), null)
    assert.equal(w.sent.length, 0)
  })

  it('tries again at the next refresh when the node does not take it, and tells the reason once', () => {
    const w = world([{ kind: 'unreachable', reason: 'no node' }, { kind: 'unreachable', reason: 'no node' }, { kind: 'taken', id: 'm1', state: 'delivered' }])
    const config = configOf()
    const first = tellLeadOfStaffing(config, w.ports, w.path, [], board, seen('app#12')(30), NOW, 'box-1')
    assert.match(first ?? '', /could not be told to add members \(tried again at the next refresh\): the node could not be reached: no node$/)
    assert.equal(tellLeadOfStaffing(config, w.ports, w.path, [], board, seen('app#12')(30), NOW, 'box-1'), null)
    assert.match(tellLeadOfStaffing(config, w.ports, w.path, [], board, seen('app#12')(30), NOW, 'box-1') ?? '', /is told to add members/)
    assert.equal(w.sent.length, 3)
  })
})
