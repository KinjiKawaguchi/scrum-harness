import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { alertStep } from '../src/alerts/run.ts'
import { writeAlertState } from '../src/alerts/state.ts'
import { EMPTY_ALERT_STATE } from '../src/alerts/types.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { FINDING_ADDRESSEE_RULE, isLeadSeen } from '../src/board/finding-teams.ts'
import type { Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { paths, writeJson } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, pr, snapshot } from './helpers.ts'

const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const team = { team: 'web' }
const items = [issue(100, { ...team, status: 'Next' }), issue(1, { ...team, epic: 'app#100', status: 'Next' }), issue(2, { ...team, status: 'In Progress', assignee: null }), issue(3, { ...team, reason: 'Needs decision' }), issue(4, { ...team, status: 'In Progress', assignee: 'SWE1', updatedAt: ago(30 * 60) }), pr(7, { ...team, state: 'OPEN' })]
const board = { ...snapshot(items), fetchedAt: NOW.toISOString() }
const settings = { alerts: { enabled: true, liaison: 'Liaison', epicStallMinutes: 60, emptyEscalateMinutes: 30, isDesktopEnabled: false, parkedLabels: [], epicPushMinutes: 1440, emptyPushMinutes: 60 }, readerGate: { readers: ['Reader'], minutes: 30 } }
const alerts = { ...EMPTY_ALERT_STATE, epics: { 'app#100': ago(90) } }
const own = {
  dispatches: [{ at: ago(5), member: 'SWE1', label: 'app#1', title: 'issue 1' }],
  ticketOrphans: { 'app#2': ago(120) },
  alerts,
}
const sessions = fakePorts().sessions

describe('the findings of a team that reads the whole board, where the lead of the team an item is for runs', () => {
  let at: string
  let wholeDir: string
  let webDir: string
  let previous: string | undefined
  const wholeConfig = { ...base, ...settings } as unknown as Config

  beforeEach(() => {
    at = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-finding-teams-')))
    const shared = join(at, 'shared')
    wholeDir = join(at, 'whole')
    webDir = join(at, 'web')
    for (const dir of [shared, wholeDir, webDir]) mkdirSync(dir, { recursive: true })
    previous = process.env.SCRUM_SHARED_DIR
    process.env.SCRUM_SHARED_DIR = shared
    const record = (value: string | null) => ({ key: 'k', name: value ?? 'whole', at: NOW.toISOString(), field: value === null ? null : 'Team', value, adoptsUnassigned: false, lead: 'WebLead', teams: { web: items.length } })
    writeFileSync(join(shared, 'scopes.json'), JSON.stringify({ version: 1, records: { [wholeDir]: record(null), [webDir]: record('web') } }))
    const p = paths(wholeDir)
    writeJson(join(wholeDir, 'config.json'), wholeConfig)
    saveSnapshot(p, board)
    writeAlertState(p, alerts)
  })
  afterEach(() => {
    if (previous === undefined) delete process.env.SCRUM_SHARED_DIR
    else process.env.SCRUM_SHARED_DIR = previous
  })

  const seenLead = (): void => {
    mkdirSync(dirname(paths(webDir).memberStates), { recursive: true })
    writeFileSync(paths(webDir).memberStates, `${JSON.stringify({ at: ago(30), sessionId: 's1', name: 'WebLead', state: 'busy' })}\n`)
  }
  const raised = (): string[] =>
    lintAll({ ...loadContext(paths(wholeDir), wholeConfig, NOW, sessions), snapshot: board, ...own }).active
      .filter((found) => /(^|\/)app#/.test(found.subject) || found.rule === FINDING_ADDRESSEE_RULE)
      .map((found) => `${found.rule} ${found.subject}`)
  const told = (): string[] => alertStep(paths(wholeDir), wholeConfig, NOW, { isLiaison: true, sessions, notify: () => true }).map((notice) => notice.key)

  it('leave the findings read from the board to that lead, and keep the ones that rest on this team\'s own records, with the owner told of a stall as before', () => {
    seenLead()
    const found = raised()
    assert.ok(!found.includes('B-DOING-NO-ASSIGNEE app#2'), found.join(', '))
    for (const kept of ['A-DISPATCHED app#1', 'M-TICKET-ORPHAN app#2', 'E-STALL app#100', 'T-DOING-UNTOUCHED app#4']) assert.ok(found.includes(kept), `${kept} in ${found.join(', ')}`)
    assert.ok(!found.some((one) => one.startsWith(FINDING_ADDRESSEE_RULE)), found.join(', '))
    assert.ok(told().some((key) => key.startsWith('E-STALL')))
  })

  it('stay with this team, and are named, where no session of that lead was seen lately', () => {
    const found = raised()
    assert.ok(found.includes('B-DOING-NO-ASSIGNEE app#2'), found.join(', '))
    assert.ok(found.some((one) => one.startsWith(FINDING_ADDRESSEE_RULE)), found.join(', '))
  })

  it('stay with this team where the record of the other team names no lead', () => {
    seenLead()
    const shared = process.env.SCRUM_SHARED_DIR as string
    const record = { key: 'k', name: 'web', at: NOW.toISOString(), field: 'Team', value: 'web', adoptsUnassigned: false, teams: { web: items.length } }
    writeFileSync(join(shared, 'scopes.json'), JSON.stringify({ version: 1, records: { [wholeDir]: { ...record, field: null, value: null }, [webDir]: record } }))
    assert.ok(raised().includes('B-DOING-NO-ASSIGNEE app#2'))
  })
})

describe('a lead that is running', () => {
  it('is one a session of whose name was seen in the last day by the hooks of its team', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-lead-seen-'))
    const marks = paths(dir).memberStates
    mkdirSync(dirname(marks), { recursive: true })
    const line = (name: string, at: string): string => `${JSON.stringify({ at, sessionId: `s-${name}`, name, state: 'idle' })}\n`
    assert.equal(isLeadSeen(dir, 'WebLead', NOW), false)
    writeFileSync(marks, line('WebLead', ago(25 * 60)) + line('Other', ago(5)))
    assert.equal(isLeadSeen(dir, 'WebLead', NOW), false)
    writeFileSync(marks, line('WebLead', ago(25 * 60)) + line('WebLead (2)', ago(60)))
    assert.equal(isLeadSeen(dir, 'WebLead', NOW), true)
  })
})
