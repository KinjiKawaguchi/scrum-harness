import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_LEAD_PUSH_MINUTES, DEFAULT_LEAD_SILENT_MINUTES, leadSilentOf, parseAlerts } from '../src/alerts/config.ts'
import { alertStep } from '../src/alerts/run.ts'
import { advanceSilent, evaluateLeadSilent, LEAD_SILENT_RULE } from '../src/alerts/silent.ts'
import { readAlertState } from '../src/alerts/state.ts'
import { releaseDue } from '../src/alerts/throttle.ts'
import { EMPTY_ALERT_STATE, type Notice } from '../src/alerts/types.ts'
import type { SilentEntry } from '../src/alerts/types.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { ackCommand } from '../src/cli-commands.ts'
import { LEAD_ACK_MAX_MINUTES } from '../src/alerts/lead-ack.ts'
import { wakeIdleLead } from '../src/otherteams/wake.ts'
import type { SessionSignal } from '../src/team/types.ts'
import type { Config } from '../src/config.ts'
import type { Ack } from '../src/findings/acks.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { makeFinding, type Severity } from '../src/findings/types.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import { alerts, minutesAgo, minutesLater } from './alerts-fixtures.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const found = (rule: string, subject: string, severity: Severity = 'medium') => makeFinding({ rule, subject, severity, message: 'm', fix: 'f' })
const entry = (minutes: number, label: string): SilentEntry => ({ since: minutesAgo(minutes), label })
const config = { ...base, members: [], alerts: { ...alerts, leadSilentMinutes: 60, leadPushMinutes: 120 } } as Config

describe('the findings the lead has not acted on', () => {
  it('are the findings of medium or above that stand, each from when it was first seen, and a finding that is gone is forgotten', () => {
    const before = { 'T-IDLE:alice': entry(90, 'T-IDLE alice'), 'B-GONE:x': entry(30, 'B-GONE x') }
    const after = advanceSilent(before, [found('T-IDLE', 'alice'), found('B-DOING-NO-ASSIGNEE', 'app#7', 'high')], new Set(), NOW)
    assert.deepEqual(after, { 'T-IDLE:alice': entry(90, 'T-IDLE alice'), 'B-DOING-NO-ASSIGNEE:app#7': { since: NOW.toISOString(), label: 'B-DOING-NO-ASSIGNEE app#7' } })
  })

  it('leave out the findings below medium, the ones the owner has a notice of already, and the finding of the rule itself', () => {
    const own = found('E-STALL', 'app#100', 'high')
    const after = advanceSilent(undefined, [found('X-LOW', 'a', 'low'), own, found(LEAD_SILENT_RULE, 'lead', 'high'), found('T-IDLE', 'alice')], new Set([own.key]), NOW)
    assert.deepEqual(Object.keys(after), ['T-IDLE:alice'])
  })
})

describe('the finding of the lead that leaves findings unanswered', () => {
  it('is none until a finding has stood for the minutes the team set (60 by default), and none for no record at all', () => {
    assert.deepEqual(evaluateLeadSilent(undefined, config, NOW), { findings: [], owner: [] })
    assert.deepEqual(evaluateLeadSilent({ a: entry(59, 'T-IDLE alice') }, config, NOW), { findings: [], owner: [] })
    assert.equal(evaluateLeadSilent({ a: entry(60, 'T-IDLE alice') }, config, NOW).findings.length, 1)
    const quick = { ...config, alerts: { ...alerts, leadSilentMinutes: 15 } } as Config
    assert.equal(evaluateLeadSilent({ a: entry(15, 'T-IDLE alice') }, quick, NOW).findings.length, 1)
  })

  it('is one high finding that names the findings and how long each has stood, the oldest first, at most five and the rest counted', () => {
    const many = Object.fromEntries(Array.from({ length: 7 }, (_, index) => [`k${index}`, entry(70 + index, `T-IDLE m${index}`)]))
    const [finding] = evaluateLeadSilent(many, config, NOW).findings
    assert.equal(finding?.rule, LEAD_SILENT_RULE)
    assert.equal(finding?.severity, 'high')
    assert.match(finding?.message ?? '', /^7 findings of medium or above have stood for 60 minutes or more with no acknowledgement and no change: T-IDLE m6 \(76 min\), /)
    assert.match(finding?.message ?? '', /, and 2 more\./)
    assert.doesNotMatch(finding?.message ?? '', /T-IDLE m0/)
    assert.match(evaluateLeadSilent({ a: entry(61, 'T-IDLE alice') }, config, NOW).findings[0]?.message ?? '', /^1 finding of medium or above has stood/)
  })

  it('has another key for another oldest finding, so that a new stretch of silence is told anew', () => {
    const first = evaluateLeadSilent({ a: entry(95, 'T-IDLE alice') }, config, NOW).findings[0]?.key
    const second = evaluateLeadSilent({ a: entry(70, 'T-IDLE alice') }, config, NOW).findings[0]?.key
    assert.notEqual(first, second)
    assert.equal(evaluateLeadSilent({ a: entry(95, 'T-IDLE alice'), b: entry(65, 'T-IDLE bob') }, config, NOW).findings[0]?.key, first)
  })

  it('is one notice to the owner, with the interval the team set (120 minutes by default), that carries the key of the finding', () => {
    const { findings, owner } = evaluateLeadSilent({ a: entry(95, 'T-IDLE alice') }, config, NOW)
    assert.equal(owner.length, 1)
    assert.equal(owner[0]?.key, findings[0]?.key)
    assert.equal(owner[0]?.kind, 'owner')
    assert.deepEqual(owner[0]?.throttle?.key, 'lead-silent')
    assert.equal(owner[0]?.throttle?.minutes, 120)
    assert.match(owner[0]?.desktop?.body ?? '', /Lead has left 1 finding unanswered for 95 min: T-IDLE alice \(95 min\)\./)
    const slow = { ...config, alerts: { ...alerts, leadSilentMinutes: 60, leadPushMinutes: 30 } } as Config
    assert.equal(evaluateLeadSilent({ a: entry(95, 'T-IDLE alice') }, slow, NOW).owner[0]?.throttle?.minutes, 30)
  })
})

describe('an acknowledgement of the findings of the lead\'s silence', () => {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-lead-ack-')))
  const ack = (rule: string, length: string) => ackCommand(p, [rule, 'lead'], { for: length, reason: 'Intended wait' }, config, NOW)

  it('lasts at most an hour, for the silence and for a message of the owner with no answer', () => {
    assert.equal(LEAD_ACK_MAX_MINUTES, 60)
    for (const rule of [LEAD_SILENT_RULE, 'M-OWNER-UNANSWERED']) {
      assert.match(ack(rule, '2h'), new RegExp(`^A ${rule} acknowledgement lasts at most 1 hour`))
      assert.match(ack(rule, '61m'), /at most 1 hour/)
      assert.match(ack(rule, '1h'), /^Acknowledged:/)
      assert.match(ack(rule, '30m'), /^Acknowledged:/)
    }
  })

  it('leaves the acknowledgements of other rules as they were', () => {
    assert.match(ack('E-STALL', '5h'), /^Acknowledged:/)
  })
})

describe('the settings of the finding', () => {
  it('are read from the alerts section, must be positive numbers, and default to 60 and 120', () => {
    assert.deepEqual(leadSilentOf({ ...base, alerts: undefined } as Config), { minutes: DEFAULT_LEAD_SILENT_MINUTES, pushMinutes: DEFAULT_LEAD_PUSH_MINUTES })
    assert.equal(DEFAULT_LEAD_SILENT_MINUTES, 60)
    assert.equal(DEFAULT_LEAD_PUSH_MINUTES, 120)
    const parsed = parseAlerts({ enabled: true, leadSilentMinutes: 30, leadPushMinutes: 45 })
    assert.equal(parsed?.leadSilentMinutes, 30)
    assert.equal(parsed?.leadPushMinutes, 45)
    assert.equal(parseAlerts({ enabled: true })?.leadSilentMinutes, undefined)
    for (const bad of [0, -1, '30', null]) {
      assert.equal(parseAlerts({ enabled: true, leadSilentMinutes: bad }), undefined, String(bad))
      assert.equal(parseAlerts({ enabled: true, leadPushMinutes: bad }), undefined, String(bad))
    }
  })
})

describe('the state the watch keeps of it', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-lead-silent-state-')))
  })

  it('is read as no record from a state written before it was kept, and from one that is not of the form', () => {
    writeJson(p.alertsState, { epics: {}, empty: {}, desktopSent: [], liaisonSent: [], ownerPushedAt: {} })
    assert.equal('silent' in readAlertState(p), false)
    writeJson(p.alertsState, { epics: {}, empty: {}, desktopSent: [], liaisonSent: [], ownerPushedAt: {}, silent: 'x' })
    assert.equal('silent' in readAlertState(p), false)
    writeJson(p.alertsState, { epics: {}, empty: {}, desktopSent: [], liaisonSent: [], ownerPushedAt: {}, silent: { good: { since: NOW.toISOString(), label: 'T-IDLE a' }, bad: { since: 5 } } })
    assert.deepEqual(readAlertState(p).silent, { good: { since: NOW.toISOString(), label: 'T-IDLE a' } })
  })
})

describe('a watch round', () => {
  let p: Paths
  let sent: (readonly [string, string])[]
  const notify = (title: string, body: string): void => {
    sent.push([title, body])
  }
  let assignee: string | null = null
  /** A round at `now` over a board that was read at `now`, so that its own age is no finding. */
  const step = (now: Date, cfg: Config = config) => {
    saveSnapshot(p, { ...snapshot([issue(7, { status: 'In Progress', assignee })]), fetchedAt: now.toISOString() })
    return alertStep(p, cfg, now, { notify, sessions: fakePorts().sessions, isLiaison: false })
  }
  const leadFindings = (now: Date): string[] => lintAll(loadContext(p, config, now, fakePorts().sessions)).active.filter((one) => one.rule === LEAD_SILENT_RULE).map((one) => one.message)

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-lead-silent-')))
    sent = []
    assignee = null
  })

  it('tells the lead and the owner once, when a finding has stood for an hour with no acknowledgement, and not before', () => {
    step(NOW)
    assert.deepEqual(Object.values(readAlertState(p).silent ?? {}).map((one) => one.label), ['B-DOING-NO-ASSIGNEE app#7'])
    step(minutesLater(59))
    assert.equal(sent.length, 0)
    assert.deepEqual(leadFindings(minutesLater(59)), [])
    step(minutesLater(60))
    assert.equal(sent.length, 1)
    assert.match(sent[0]?.[1] ?? '', /Lead has left 1 finding unanswered for 1 h: B-DOING-NO-ASSIGNEE app#7 \(1 h\)\./)
    assert.equal(leadFindings(minutesLater(60)).length, 1)
    step(minutesLater(61))
    step(minutesLater(100))
    assert.equal(sent.length, 1)
  })

  it('tells the owner again every interval for as long as the finding stands, and not before', () => {
    step(NOW)
    step(minutesLater(60))
    assert.equal(sent.length, 1)
    step(minutesLater(179))
    assert.equal(sent.length, 1)
    step(minutesLater(180))
    assert.equal(sent.length, 2)
    step(minutesLater(200))
    assert.equal(sent.length, 2)
    step(minutesLater(300))
    assert.equal(sent.length, 3)
    assert.match(sent[2]?.[1] ?? '', /Lead has left 1 finding unanswered for 5 h: B-DOING-NO-ASSIGNEE app#7 \(5 h\)\./)
  })

  it('tells the owner again at the interval the team set, and tells the liaison again with it', () => {
    const quick = { ...config, alerts: { ...config.alerts!, leadPushMinutes: 30 } } as Config
    const told: string[] = []
    const round = (now: Date) => {
      saveSnapshot(p, { ...snapshot([issue(7, { status: 'In Progress', assignee })]), fetchedAt: now.toISOString() })
      return alertStep(p, quick, now, { notify, sessions: fakePorts().sessions, isLiaison: true })
    }
    for (const at of [NOW, minutesLater(60), minutesLater(89), minutesLater(90), minutesLater(120)]) told.push(...round(at).filter((notice) => notice.key.startsWith('M-LEAD-SILENT')).map(() => at.toISOString()))
    assert.deepEqual(told, [minutesLater(60), minutesLater(90), minutesLater(120)].map((at) => at.toISOString()))
    assert.equal(sent.length, 3)
  })

  it('counts a finding from when it was first seen, not from the last round, and forgets one that the lead acknowledged', () => {
    step(NOW)
    step(minutesLater(30))
    assert.equal(readAlertState(p).silent?.['B-DOING-NO-ASSIGNEE:app#7']?.since, NOW.toISOString())
    const ack: Ack = { rule: 'B-DOING-NO-ASSIGNEE', subject: 'app#7', until: minutesLater(240).toISOString(), reason: 'Intended wait', at: NOW.toISOString() }
    writeJson(p.acks, [ack])
    step(minutesLater(70))
    assert.equal(sent.length, 0)
    assert.deepEqual(Object.values(readAlertState(p).silent ?? {}).map((one) => one.label), [])
    assert.deepEqual(leadFindings(minutesLater(70)), [])
  })

  it('does not count a finding that goes away and comes back as one that has stood all the time', () => {
    step(NOW)
    assignee = 'SWE1'
    step(minutesLater(40))
    assert.equal(Object.keys(readAlertState(p).silent ?? {}).length, 0)
    assignee = null
    step(minutesLater(50))
    step(minutesLater(90))
    assert.equal(sent.length, 0)
    step(minutesLater(110))
    assert.equal(sent.length, 1)
  })

  it('remembers when the owner was told for as long as the interval of the notice, whatever the intervals of the other notices are', () => {
    const short = { ...config, alerts: { ...config.alerts!, epicPushMinutes: 10, emptyPushMinutes: 10, leadPushMinutes: 120 } } as Config
    step(NOW, short)
    step(minutesLater(60), short)
    step(minutesLater(100), short)
    assert.deepEqual(Object.keys(readAlertState(p).ownerPushedAt), ['lead-silent'])
  })

  it('tells nothing where alerts are off', () => {
    const off = { ...config, alerts: undefined } as Config
    alertStep(p, off, NOW, { notify, sessions: fakePorts().sessions, isLiaison: false })
    alertStep(p, off, minutesLater(90), { notify, sessions: fakePorts().sessions, isLiaison: false })
    assert.equal(sent.length, 0)
  })
})

describe('the lead that has left findings unanswered', () => {
  const signal = (name: string, state: SessionSignal['state']): SessionSignal => ({ sessionId: `sess-${name}`, name, state, since: minutesAgo(10), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })
  const woken = { ...config, launch: { tmuxSession: 'lead-session', members: {} } } as unknown as Config
  let p: Paths
  let said: string[]
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-lead-woken-')))
    said = []
    saveSnapshot(p, { ...snapshot([issue(7, { status: 'In Progress', assignee: null })]), fetchedAt: NOW.toISOString() })
    writeJson(p.alertsState, { epics: {}, empty: {}, desktopSent: [], liaisonSent: [], ownerPushedAt: {}, silent: { 'B-DOING-NO-ASSIGNEE:app#7': { since: minutesAgo(90), label: 'B-DOING-NO-ASSIGNEE app#7' } } })
  })
  const wake = (state: SessionSignal['state'] = 'idle', cfg: Config = woken, windows: readonly string[] | null = [config.techlead]) =>
    wakeIdleLead(p, cfg, NOW, fakePorts({ members: { ...fakePorts().members, windows: () => windows, say: (_session: string, _name: string, text: string) => said.push(text) }, sessions: { find: () => ({ name: null, pid: null }), signals: () => [signal(config.techlead, state)] } }))

  it('is woken, when it is idle at its prompt and no watch runs, by one line that says so, once, in a team that does not read other teams', () => {
    const line = wake()
    assert.match(line ?? '', /^scrum-harness: M-LEAD-SILENT: 1 finding of medium or above has stood for 60 minutes or more.*B-DOING-NO-ASSIGNEE app#7 \((1 h 30 min|90 min)\)/)
    assert.equal(said.length, 1)
    assert.equal(said[0]?.includes('\n'), false)
    assert.equal(wake(), null, 'told once')
    assert.equal(said.length, 1)
  })

  it('is not woken while it is busy (its hooks tell it), where it has no window, or where the team runs no alerts', () => {
    assert.equal(wake('busy'), null)
    assert.equal(wake('idle', woken, []), null)
    assert.equal(wake('idle', { ...woken, alerts: undefined } as Config), null)
    assert.equal(said.length, 0)
  })
})

describe('what is shown again', () => {
  const notice = (key: string, renews: boolean): Notice => ({ key, kind: 'owner', text: 't', throttle: { key: `t-${key}`, head: 'h', detail: 'd', minutes: 120, ...(renews ? { renews: true as const } : {}) } })
  const shown = (pushed: Record<string, string>) => ({ ...EMPTY_ALERT_STATE, desktopSent: ['a', 'b'], liaisonSent: ['a', 'b', 'c'], ownerPushedAt: pushed })

  it('is a notice that renews, once its interval has passed since the owner was told or the time was forgotten, and no other', () => {
    const notices = [notice('a', true), notice('b', false)]
    assert.deepEqual(releaseDue(shown({ 't-a': minutesAgo(119) }), notices, NOW).desktopSent, ['a', 'b'])
    const later = releaseDue(shown({ 't-a': minutesAgo(120), 't-b': minutesAgo(500) }), notices, NOW)
    assert.deepEqual(later.desktopSent, ['b'])
    assert.deepEqual(later.liaisonSent, ['b', 'c'])
    assert.deepEqual(releaseDue(shown({}), notices, NOW).desktopSent, ['b'], 'a time that was forgotten counts as passed')
  })
})
