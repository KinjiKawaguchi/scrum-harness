import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { alertStep } from '../src/alerts/run.ts'
import { readAlertState } from '../src/alerts/state.ts'
import { evaluateAlerts } from '../src/alerts/rules.ts'
import { evaluateLeadSilent } from '../src/alerts/silent.ts'
import { EMPTY_ALERT_STATE } from '../src/alerts/types.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { isCarriedOnAbove, isRisingToUpperLead } from '../src/otherteams/rise.ts'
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
const tells = (): Config => teamConfig({ otherTeams: { tell: true }, upperLead: ABOVE })
const idle = (name: string): SessionSignal => ({ sessionId: `sess-${name}`, name, state: 'idle', since: minutesAgo(600), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })

/** The state folders of a machine side by side: the team's own (`app`), and, when given, one named `above` whose configuration is the lead above's. The team's folder. */
function machineWith(above: object | null): string {
  const root = mkdtempSync(join(tmpdir(), 'scrum-rise-machine-'))
  mkdirSync(join(root, 'app'), { recursive: true })
  writeFileSync(join(root, 'app', 'config.json'), JSON.stringify({ ...base, techlead: 'Lead', members: [] }))
  if (above !== null) {
    mkdirSync(join(root, 'above'), { recursive: true })
    writeFileSync(join(root, 'above', 'config.json'), JSON.stringify({ ...base, members: [], ...above }))
  }
  return join(root, 'app')
}
const carrying = { techlead: ABOVE.name, otherTeams: { enabled: true }, alerts: settings }

describe('whether something carries on what the team tells the lead above', () => {
  it('is a lead above, beside the team on this machine, that reads other teams and runs alerts', () => {
    assert.equal(isCarriedOnAbove(machineWith(carrying), tells()), true)
  })

  it('is not, where the lead above runs no alerts, reads no other team, is another agent, or is not on this machine', () => {
    assert.equal(isCarriedOnAbove(machineWith({ ...carrying, alerts: undefined }), tells()), false)
    assert.equal(isCarriedOnAbove(machineWith({ ...carrying, alerts: { ...settings, enabled: false } }), tells()), false)
    assert.equal(isCarriedOnAbove(machineWith({ ...carrying, otherTeams: undefined }), tells()), false)
    assert.equal(isCarriedOnAbove(machineWith({ ...carrying, techlead: 'Someone' }), tells()), false)
    assert.equal(isCarriedOnAbove(machineWith(null), tells()), false)
  })

  it('is not, where the team does not tell the lead above, or names none', () => {
    assert.equal(isCarriedOnAbove(machineWith(carrying), teamConfig({ upperLead: ABOVE })), false)
    assert.equal(isCarriedOnAbove(machineWith(carrying), teamConfig({ otherTeams: { tell: true } })), false)
  })
})

describe('what the lead of a team leaves unanswered', () => {
  it('rises to the lead above first where the team tells it, its last try did not fail, and something carries it on', () => {
    assert.equal(isRisingToUpperLead(tells(), null, true), true)
    assert.equal(isRisingToUpperLead(tells(), { keys: [] }, true), true)
    assert.equal(isRisingToUpperLead(tells(), { keys: [], problem: 'the node does not take it' }, true), false)
    assert.equal(isRisingToUpperLead(tells(), null, false), false)
    assert.equal(isRisingToUpperLead(tells(), null, undefined), false)
    assert.equal(isRisingToUpperLead(teamConfig({ otherTeams: { tell: true } }), null, true), false)
    assert.equal(isRisingToUpperLead(teamConfig({ upperLead: ABOVE }), null, true), false)
    assert.equal(isRisingToUpperLead(teamConfig(), null, true), false)
  })

  it('keeps the owner from the notice of the silence for its interval where it rises, and tells the owner then if the finding still stands', () => {
    const silence = (minutes: number, isRising: boolean) => evaluateLeadSilent({ k: { since: minutesAgo(minutes), label: 'T-IDLE alice' } }, tells(), NOW, isRising)
    assert.equal(silence(60, true).findings.length, 1)
    assert.deepEqual(silence(60, true).owner, [])
    assert.deepEqual(silence(179, true).owner, [])
    assert.equal(silence(180, true).owner.length, 1)
    assert.equal(silence(60, false).owner.length, 1)
  })

  it('never keeps the owner from a message of theirs that has no answer: it is told at its own minutes', () => {
    const input = { snapshot: snapshot([]), members: [], acks: [], dispatches: [], alerts: EMPTY_ALERT_STATE, talkUnanswered: [{ id: 'a'.repeat(32), participant: 'Lead', at: minutesAgo(45) }], now: NOW, isLeadAboveCarrying: true }
    const evaluation = evaluateAlerts({ ...input, config: tells() })
    assert.deepEqual(evaluation.findings.map((finding) => finding.rule), ['M-OWNER-UNANSWERED'])
    assert.equal(evaluation.owner.length, 1)
  })

  it('has the notice of the silence held back only where the finding rises, in the evaluation of the alerts', () => {
    const input = { snapshot: snapshot([]), members: [], acks: [], dispatches: [], alerts: { ...EMPTY_ALERT_STATE, silent: { k: { since: minutesAgo(90), label: 'T-IDLE alice' } } }, now: NOW }
    assert.deepEqual(evaluateAlerts({ ...input, config: tells(), isLeadAboveCarrying: true }).owner, [])
    assert.equal(evaluateAlerts({ ...input, config: tells(), isLeadAboveCarrying: false }).owner.length, 1)
    assert.equal(evaluateAlerts({ ...input, config: tells(), isLeadAboveCarrying: true, leadTold: { keys: [], problem: 'x' } }).owner.length, 1)
    assert.equal(evaluateAlerts({ ...input, config: teamConfig(), isLeadAboveCarrying: true }).owner.length, 1)
    assert.equal(evaluateAlerts({ ...input, config: tells(), isLeadAboveCarrying: true }).findings.length, 1)
  })
})

describe('a watch round of a team that tells the lead above', () => {
  let sent: (readonly [string, string])[]
  const notify = (title: string, body: string): void => {
    sent.push([title, body])
  }
  const roundsOf = (stateDir: string, config: Config, minutes: readonly number[]): Paths => {
    const p = paths(stateDir)
    for (const at of minutes) {
      saveSnapshot(p, { ...snapshot([issue(7, { status: 'In Progress', assignee: null })]), fetchedAt: minutesLater(at).toISOString() })
      alertStep(p, config, minutesLater(at), { notify, sessions: fakePorts().sessions, isLiaison: false })
    }
    return p
  }
  const leadFindings = (p: Paths, config: Config, now: Date): string[] => lintAll(loadContext(p, config, now, fakePorts().sessions)).active.filter((one) => one.rule === 'M-LEAD-SILENT').map((one) => one.rule)

  beforeEach(() => {
    sent = []
  })

  it('tells the owner nothing for the interval while a lead above carries it on, though the lead has the finding, and tells the owner then', () => {
    const config = tells()
    const p = roundsOf(machineWith(carrying), config, [0, 61, 120, 179])
    assert.deepEqual(leadFindings(p, config, minutesLater(179)), ['M-LEAD-SILENT'])
    assert.equal(sent.length, 0)
    roundsOf(p.dir, config, [181])
    assert.equal(sent.length, 1)
  })

  it('tells the owner at the minutes of the silence where nothing carries it on, or the lead above could not be told', () => {
    roundsOf(machineWith(null), tells(), [0, 61])
    assert.equal(sent.length, 1)
    roundsOf(machineWith({ ...carrying, alerts: undefined }), tells(), [0, 61])
    assert.equal(sent.length, 2)
    const failed = machineWith(carrying)
    writeJson(paths(failed).otherTold, { keys: [], problem: 'the node does not take it' })
    roundsOf(failed, tells(), [0, 61])
    assert.equal(sent.length, 3)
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
