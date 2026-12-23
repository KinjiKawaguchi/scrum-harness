import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { alertStep } from '../src/alerts/run.ts'
import { readAlertState } from '../src/alerts/state.ts'
import { evaluateOwnerUnanswered } from '../src/alerts/owner-unanswered.ts'
import { evaluateAlerts } from '../src/alerts/rules.ts'
import { EMPTY_ALERT_STATE } from '../src/alerts/types.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { isRisingToUpperLead } from '../src/otherteams/rise.ts'
import { tellLeadOfFindings } from '../src/otherteams/tell.ts'
import type { AgentMessageSend, BoardSource } from '../src/ports/index.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { alerts, minutesAgo, minutesLater } from './alerts-fixtures.ts'
import { fakePorts } from './fake-ports.ts'
import { world as talkWorld } from './talk-fixture.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const ABOVE = { team: 'core', name: 'CoreLead' }
const settings = { ...alerts, leadSilentMinutes: 60, leadPushMinutes: 120 }
const teamConfig = (extra: object = {}): Config => parseConfig({ ...base, techlead: 'Lead', members: [], alerts: settings, ...extra }) as Config
const idle = (name: string): SessionSignal => ({ sessionId: `sess-${name}`, name, state: 'idle', since: minutesAgo(600), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })

describe('what the lead of a team leaves unanswered', () => {
  it('rises to the lead above first where the team tells it of its findings and its last try did not fail', () => {
    const tells = { otherTeams: { tell: true }, upperLead: ABOVE }
    assert.equal(isRisingToUpperLead(teamConfig(tells), null), true)
    assert.equal(isRisingToUpperLead(teamConfig(tells), { keys: [] }), true)
    assert.equal(isRisingToUpperLead(teamConfig(tells), { keys: [], problem: 'the node does not take it' }), false)
    assert.equal(isRisingToUpperLead(teamConfig({ otherTeams: { tell: true } }), null), false)
    assert.equal(isRisingToUpperLead(teamConfig({ upperLead: ABOVE }), null), false)
    assert.equal(isRisingToUpperLead(teamConfig(), null), false)
  })

  it('keeps the lead\'s findings and leaves out the owner\'s notices where it rises, for the silence and for a message of the owner', () => {
    const tells = teamConfig({ otherTeams: { tell: true }, upperLead: ABOVE })
    const input = { snapshot: snapshot([]), members: [], acks: [], dispatches: [], alerts: { ...EMPTY_ALERT_STATE, silent: { k: { since: minutesAgo(90), label: 'T-IDLE alice' } } }, talkUnanswered: [{ id: 'a'.repeat(32), participant: 'Lead', at: minutesAgo(45) }], now: NOW }
    const rising = evaluateAlerts({ ...input, config: tells })
    assert.deepEqual(rising.findings.map((finding) => finding.rule).toSorted(), ['M-LEAD-SILENT', 'M-OWNER-UNANSWERED'])
    assert.deepEqual(rising.owner, [])
    const alone = evaluateAlerts({ ...input, config: teamConfig() })
    assert.equal(alone.owner.length, 2)
    const failed = evaluateAlerts({ ...input, config: tells, leadTold: { keys: [], problem: 'x' } })
    assert.equal(failed.owner.length, 2)
    assert.equal(evaluateOwnerUnanswered([], tells, NOW).owner.length, 0)
  })
})

describe('a watch round of a team that tells the lead above', () => {
  let p: Paths
  let sent: (readonly [string, string])[]
  const notify = (title: string, body: string): void => {
    sent.push([title, body])
  }
  const step = (now: Date, config: Config) => {
    saveSnapshot(p, { ...snapshot([issue(7, { status: 'In Progress', assignee: null })]), fetchedAt: now.toISOString() })
    return alertStep(p, config, now, { notify, sessions: fakePorts().sessions, isLiaison: false })
  }
  const leadFindings = (now: Date, config: Config): string[] => lintAll(loadContext(p, config, now, fakePorts().sessions)).active.filter((one) => one.rule === 'M-LEAD-SILENT').map((one) => one.rule)
  const tells = teamConfig({ otherTeams: { tell: true }, upperLead: ABOVE })

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-lead-rises-')))
    sent = []
  })

  it('tells the owner nothing of what its lead leaves unanswered, while the lead has the finding', () => {
    step(NOW, tells)
    step(minutesLater(61), tells)
    assert.deepEqual(leadFindings(minutesLater(61), tells), ['M-LEAD-SILENT'])
    assert.equal(sent.length, 0)
  })

  it('tells the owner at once when the lead above cannot be told, and where the team does not tell it', () => {
    writeJson(p.otherTold, { keys: [], problem: 'the node does not take it' })
    step(NOW, tells)
    step(minutesLater(61), tells)
    assert.equal(sent.length, 1)
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-lead-rises-')))
    step(NOW, teamConfig())
    step(minutesLater(61), teamConfig())
    assert.equal(sent.length, 2)
  })
})

describe('the lead above', () => {
  const machine = (): { dir: string } => {
    const root = mkdtempSync(join(tmpdir(), 'scrum-lead-above-'))
    mkdirSync(join(root, 'core'), { recursive: true })
    mkdirSync(join(root, 'epic-1'), { recursive: true })
    writeFileSync(join(root, 'epic-1', 'config.json'), JSON.stringify({ ...base, techlead: 'Worker', members: ['Bob'] }))
    saveSnapshot(paths(join(root, 'epic-1')), { ...snapshot([]), fetchedAt: NOW.toISOString() })
    return { dir: join(root, 'core') }
  }

  it('counts what a team\'s lead leaves unanswered as its own, and tells the owner once it has left it unanswered for the minutes', () => {
    const { dir } = machine()
    const p = paths(dir)
    const sent: string[] = []
    const org = teamConfig({ otherTeams: { enabled: true } })
    const sessions = { find: () => ({ name: null, pid: null }), signals: () => [idle('Bob')] }
    const step = (now: Date) => {
      saveSnapshot(p, { ...snapshot([]), fetchedAt: now.toISOString() })
      alertStep(p, org, now, { notify: (_title, body) => sent.push(body), sessions, isLiaison: false })
    }
    step(NOW)
    assert.deepEqual(Object.values(readAlertState(p).silent ?? {}).map((one) => one.label), ['T-IDLE epic-1/Bob'])
    step(minutesLater(59))
    assert.equal(sent.length, 0)
    step(minutesLater(60))
    assert.equal(sent.length, 1)
    assert.match(sent[0] ?? '', /Lead has left 1 finding unanswered for 1 h: T-IDLE epic-1\/Bob \(1 h\)\./)
  })
})

describe('what the lead of a team leaves unanswered, told to the lead above', () => {
  let previous: string | undefined
  beforeEach(() => {
    previous = process.env.SCRUM_SHARED_DIR
    process.env.SCRUM_SHARED_DIR = mkdtempSync(join(tmpdir(), 'scrum-rises-shared-'))
  })
  afterEach(() => {
    if (previous === undefined) delete process.env.SCRUM_SHARED_DIR
    else process.env.SCRUM_SHARED_DIR = previous
  })

  it('is told as a finding of the team, with the span it has stood, once it is the lead\'s finding', () => {
    const config = teamConfig({
      orgUnit: 'app',
      upperLead: ABOVE,
      otherTeams: { tell: true },
      runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'alice', org: 'acme', team: 'app' } },
      launch: { tmuxSession: 'team', members: { Lead: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: { agency: '/opt/agency/bin/agency', dir: '/keys' } } } } },
    })
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-rises-told-')))
    const sent: AgentMessageSend[] = []
    const board = { ...fakePorts().board, shared: { key: 'board-key-rises' } } as unknown as BoardSource
    const ports = fakePorts({ board, agentMessages: { send: (message) => (sent.push(message), { kind: 'taken', id: 'm', state: 'delivered' } as const) } })
    const round = (now: Date) => {
      saveSnapshot(p, { ...snapshot([issue(7, { status: 'In Progress', assignee: null })]), fetchedAt: now.toISOString() })
      alertStep(p, config, now, { notify: () => undefined, sessions: ports.sessions, isLiaison: false })
      return tellLeadOfFindings(p, config, ports, now, 'box-1')
    }
    round(NOW)
    assert.equal(sent.some((one) => one.text.includes('M-LEAD-SILENT')), false)
    round(minutesLater(61))
    const told = sent.filter((one) => one.text.includes('M-LEAD-SILENT'))
    assert.equal(told.length, 1)
    assert.equal(told[0]?.to, ABOVE.name)
    assert.match(told[0]?.text ?? '', /M-LEAD-SILENT lead: \d+ findings? of medium or above ha(s|ve) stood for 60 minutes or more/)
    round(minutesLater(70))
    assert.equal(sent.filter((one) => one.text.includes('M-LEAD-SILENT')).length, 1)
  })
})
