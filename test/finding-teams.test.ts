import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { FINDING_ADDRESSEE_RULE, routeToTeams } from '../src/board/finding-teams.ts'
import type { ScopeRecord } from '../src/board/scopes.ts'
import type { BoardItem, Snapshot } from '../src/board/types.ts'
import { makeFinding, type Finding } from '../src/findings/types.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { paths } from '../src/store.ts'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const DIR = '/state/lead'
const item = (number: number, team: string | null): BoardItem => ({ itemId: `i${number}`, kind: 'issue', repo: 'acme/app', number, title: 't', state: 'OPEN', author: null, status: 'In Progress', reason: null, since: null, owner: null, team, assignee: null }) as BoardItem
const snapshot = { items: [item(1, 'web'), item(2, 'api'), item(3, 'ghost'), item(4, null)] } as unknown as Snapshot
const about = (subject: string): Finding => makeFinding({ rule: 'B-DOING-NO-ASSIGNEE', subject, severity: 'medium', message: 'm' })
const record = (over: Partial<ScopeRecord> = {}): ScopeRecord => ({ key: 'k', name: 'n', at: NOW.toISOString(), field: 'Team', value: 'web', adoptsUnassigned: false, teams: {}, ...over })
const whole = record({ field: null, value: null })
const read = (records: Record<string, ScopeRecord>) => ({ status: 'ok' as const, records: new Map(Object.entries(records)) })
const found = [about('app#1'), about('app#2'), about('app#3'), about('app#4'), about('alice')]
const subjects = (findings: readonly Finding[]): string[] => findings.map((one) => one.subject)

describe('the findings about an item are for the lead of the team the item is for', () => {
  it('a team that reads the whole board leaves the findings of the items of a team with a lead on this machine to that lead', () => {
    const routed = routeToTeams(found, snapshot, read({ [DIR]: whole, '/state/web': record(), '/state/api': record({ value: 'api' }) }), DIR, NOW)
    assert.deepEqual(subjects(routed.filter((one) => one.rule === 'B-DOING-NO-ASSIGNEE')), ['app#3', 'app#4', 'alice'])
  })

  it('says, in a finding of its own, that the findings of the items of a team that no team of this machine has as its scope come to it', () => {
    const routed = routeToTeams(found, snapshot, read({ [DIR]: whole, '/state/web': record() }), DIR, NOW)
    const said = routed.filter((one) => one.rule === FINDING_ADDRESSEE_RULE)
    assert.equal(said.length, 1)
    assert.equal(said[0]?.severity, 'medium')
    assert.match(said[0]?.message ?? '', /"api" \(1 finding\), "ghost" \(1 finding\)/)
    assert.deepEqual(subjects(routed.filter((one) => one.rule === 'B-DOING-NO-ASSIGNEE')), ['app#2', 'app#3', 'app#4', 'alice'])
  })

  it('says nothing where every team of the items has a lead of its own', () => {
    const routed = routeToTeams([about('app#1')], snapshot, read({ [DIR]: whole, '/state/web': record() }), DIR, NOW)
    assert.deepEqual(routed, [])
  })

  it('leaves a team with a team section alone, as its findings are its own already', () => {
    const scoped = read({ [DIR]: record({ value: 'web' }), '/state/api': record({ value: 'api' }) })
    assert.deepEqual(routeToTeams(found, snapshot, scoped, DIR, NOW), found)
  })

  it('leaves nothing out where the records of the scopes cannot be read, or this team\'s own is missing, or the board is not shared, or sharing is off', () => {
    assert.deepEqual(routeToTeams(found, snapshot, null, DIR, NOW), found)
    assert.deepEqual(routeToTeams(found, snapshot, { status: 'unreadable' }, DIR, NOW), found)
    assert.deepEqual(routeToTeams(found, snapshot, { status: 'missing' }, DIR, NOW), found)
    assert.deepEqual(routeToTeams(found, snapshot, read({ '/state/web': record() }), DIR, NOW), found)
    assert.deepEqual(routeToTeams(found, snapshot, read({ [DIR]: { ...whole, key: null }, '/state/web': record() }), DIR, NOW), found)
  })

  it('does not take the lead of a team whose record is of another board or has not been renewed for a day as a lead to leave the findings to', () => {
    const stale = new Date(NOW.getTime() - 25 * 3_600_000).toISOString()
    const routed = routeToTeams([about('app#1')], snapshot, read({ [DIR]: whole, '/state/web': record({ at: stale }), '/state/api': record({ key: 'other', value: 'web' }) }), DIR, NOW)
    assert.deepEqual(subjects(routed), ['app#1', 'team-values'])
  })

  it('leaves a finding that is not about an item alone', () => {
    const routed = routeToTeams([about('alice'), about('app#99')], snapshot, read({ [DIR]: whole, '/state/web': record() }), DIR, NOW)
    assert.deepEqual(subjects(routed), ['alice', 'app#99'])
  })
})

describe('the findings of a team that reads the whole board', () => {
  it('leave out those of the items of a team with a lead, and name the others, through lint', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-finding-teams-')))
    const context = { ...loadContext(p, base, NOW, fakePorts().sessions), snapshot: { ...snapshot, openIssues: [], fetchedAt: NOW.toISOString() } as unknown as Snapshot, scopes: read({ [p.dir]: whole, '/state/web': record() }), stateDir: p.dir }
    const subjectsOf = (rule: string): string[] => lintAll(context).active.filter((one) => one.rule === rule).map((one) => one.subject)
    const noAssignee = subjectsOf('B-DOING-NO-ASSIGNEE')
    assert.ok(!noAssignee.includes('app#1'), noAssignee.join(','))
    assert.ok(noAssignee.includes('app#2'), noAssignee.join(','))
    assert.deepEqual(subjectsOf(FINDING_ADDRESSEE_RULE), ['team-values'])
  })
})
