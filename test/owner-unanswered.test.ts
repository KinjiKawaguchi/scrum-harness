import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_OWNER_WAIT_MINUTES, ownerWaitOf, parseAlerts } from '../src/alerts/config.ts'
import { evaluateOwnerUnanswered, OWNER_UNANSWERED_RULE, UNANSWERED_KEEP_MINUTES } from '../src/alerts/owner-unanswered.ts'
import { alertStep } from '../src/alerts/run.ts'
import { readAlertState } from '../src/alerts/state.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { wakeIdleLead } from '../src/otherteams/wake.ts'
import type { SessionSignal } from '../src/team/types.ts'
import type { Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { paths, type Paths } from '../src/store.ts'
import { createMessage, markHeldAnswer, markReplied, readUnansweredMessages, settle, type StoredMessage } from '../src/talk/store.ts'
import { alerts, minutesAgo, minutesLater } from './alerts-fixtures.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const config = { ...base, members: [], alerts: { ...alerts, leadSilentMinutes: 1_000_000, ownerWaitMinutes: 30, leadPushMinutes: 120 } } as Config
const ids = ['a'.repeat(32), 'b'.repeat(32), 'c'.repeat(32), 'd'.repeat(32)]
const stored = (id: string, participant: string, at: string): StoredMessage => ({ id, to: participant, participant, at, expiresAt: new Date(Date.parse(at) + 3_600_000).toISOString(), by: 'owner', signed: {}, definitionVersion: 1, state: 'queued' })
const waited = (id: string, participant: string, minutes: number) => ({ id, participant, at: minutesAgo(minutes) })

describe('the owner\'s messages that have no answer', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'scrum-unanswered-'))
  })

  it('are the queued ones and the delivered ones whose answer was not taken; an answered one, an expired one and a held answer\'s message are told apart', () => {
    const queued = stored(ids[0] as string, 'Lead', minutesAgo(40))
    const delivered = stored(ids[1] as string, 'SWE1', minutesAgo(40))
    const answered = stored(ids[2] as string, 'SWE2', minutesAgo(40))
    const held = stored(ids[3] as string, 'SWE3', minutesAgo(40))
    for (const message of [queued, delivered, answered, held]) createMessage(dir, message)
    const afterDelivery = [delivered, answered, held].map((message) => settle(dir, message, { state: 'delivered' }))
    markReplied(dir, afterDelivery[1] as StoredMessage, NOW)
    markHeldAnswer(dir, afterDelivery[2] as StoredMessage, NOW)
    assert.deepEqual(readUnansweredMessages(dir, NOW, UNANSWERED_KEEP_MINUTES).map((one) => one.participant).toSorted(), ['Lead', 'SWE1', 'SWE3'])
    settle(dir, queued, { state: 'expired' })
    assert.deepEqual(readUnansweredMessages(dir, NOW, UNANSWERED_KEEP_MINUTES).map((one) => one.participant).toSorted(), ['SWE1', 'SWE3'])
  })

  it('leave out a message older than the minutes kept, and read nothing where there is no store', () => {
    createMessage(dir, stored(ids[0] as string, 'Lead', minutesAgo(UNANSWERED_KEEP_MINUTES + 1)))
    createMessage(dir, stored(ids[1] as string, 'SWE1', minutesAgo(UNANSWERED_KEEP_MINUTES - 1)))
    assert.deepEqual(readUnansweredMessages(dir, NOW, UNANSWERED_KEEP_MINUTES).map((one) => one.participant), ['SWE1'])
    assert.deepEqual(readUnansweredMessages(join(tmpdir(), 'scrum-unanswered-none'), NOW, UNANSWERED_KEEP_MINUTES), [])
  })
})

describe('the finding of an owner\'s message that has no answer', () => {
  it('is none until a message has waited the minutes the team set (30 by default)', () => {
    assert.deepEqual(evaluateOwnerUnanswered([], config, NOW), { findings: [], owner: [] })
    assert.deepEqual(evaluateOwnerUnanswered([waited(ids[0] as string, 'Lead', 29)], config, NOW), { findings: [], owner: [] })
    assert.equal(evaluateOwnerUnanswered([waited(ids[0] as string, 'Lead', 30)], config, NOW).findings.length, 1)
    const slow = { ...config, alerts: { ...alerts, ownerWaitMinutes: 90 } } as Config
    assert.equal(evaluateOwnerUnanswered([waited(ids[0] as string, 'Lead', 60)], slow, NOW).findings.length, 0)
  })

  it('is one high finding that names whom each message is for and how long it has waited, the oldest first, at most five and the rest counted', () => {
    const many = Array.from({ length: 7 }, (_, index) => waited(`${index}`.repeat(32), `Member${index}`, 40 + index))
    const [finding] = evaluateOwnerUnanswered(many, config, NOW).findings
    assert.equal(finding?.rule, OWNER_UNANSWERED_RULE)
    assert.equal(finding?.severity, 'high')
    assert.match(finding?.message ?? '', /^7 messages of the owner have waited 30 minutes or more with no answer: for Member6 \(46 min\), for Member5 \(45 min\)/)
    assert.match(finding?.message ?? '', /, and 2 more$/)
    assert.doesNotMatch(finding?.message ?? '', /Member0/)
    assert.match(evaluateOwnerUnanswered([waited(ids[0] as string, 'Lead', 45)], config, NOW).findings[0]?.message ?? '', /^1 message of the owner has waited/)
  })

  it('is one notice to the owner that carries the key of the finding, throttled as the lead\'s silence is (120 minutes by default)', () => {
    const { findings, owner } = evaluateOwnerUnanswered([waited(ids[0] as string, 'Lead', 45)], config, NOW)
    assert.equal(owner.length, 1)
    assert.equal(owner[0]?.key, findings[0]?.key)
    assert.deepEqual(owner[0]?.throttle?.key, 'owner-unanswered')
    assert.equal(owner[0]?.throttle?.minutes, 120)
    assert.match(owner[0]?.desktop?.body ?? '', /^1 message of yours has waited 45 min with no answer: for Lead \(45 min\)\.$/)
    const quick = { ...config, alerts: { ...alerts, leadPushMinutes: 20 } } as Config
    assert.equal(evaluateOwnerUnanswered([waited(ids[0] as string, 'Lead', 45)], quick, NOW).owner[0]?.throttle?.minutes, 20)
  })

  it('has another key for another oldest message, so that a new wait is told anew', () => {
    const first = evaluateOwnerUnanswered([waited(ids[0] as string, 'Lead', 45)], config, NOW).findings[0]?.key
    const second = evaluateOwnerUnanswered([waited(ids[1] as string, 'Lead', 45)], config, NOW).findings[0]?.key
    assert.notEqual(first, second)
  })
})

describe('the setting of the finding', () => {
  it('is read from the alerts section, must be a positive number, and defaults to 30', () => {
    assert.equal(DEFAULT_OWNER_WAIT_MINUTES, 30)
    assert.equal(ownerWaitOf({ ...base, alerts: undefined } as Config).minutes, 30)
    assert.equal(parseAlerts({ enabled: true, ownerWaitMinutes: 10 })?.ownerWaitMinutes, 10)
    assert.equal(parseAlerts({ enabled: true })?.ownerWaitMinutes, undefined)
    for (const bad of [0, -5, '10', null]) assert.equal(parseAlerts({ enabled: true, ownerWaitMinutes: bad }), undefined, String(bad))
  })
})

describe('a watch round', () => {
  let p: Paths
  let sent: (readonly [string, string])[]
  const notify = (title: string, body: string): void => {
    sent.push([title, body])
  }
  const step = (now: Date) => {
    saveSnapshot(p, { ...snapshot([issue(7, { status: 'In Progress', assignee: 'SWE1' })]), fetchedAt: now.toISOString() })
    return alertStep(p, config, now, { notify, sessions: fakePorts().sessions, isLiaison: false })
  }
  const found = (now: Date): string[] => lintAll(loadContext(p, config, now, fakePorts().sessions)).active.filter((one) => one.rule === OWNER_UNANSWERED_RULE).map((one) => one.message)

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-owner-unanswered-')))
    sent = []
  })

  it('tells the lead and the owner once, when a message has waited half an hour, and not before; the finding goes when the message is answered', () => {
    const message = stored(ids[0] as string, 'Lead', NOW.toISOString())
    createMessage(p.talk, message)
    const delivered = settle(p.talk, message, { state: 'delivered' })
    step(minutesLater(29))
    assert.equal(sent.length, 0)
    assert.deepEqual(found(minutesLater(29)), [])
    step(minutesLater(30))
    assert.equal(sent.length, 1)
    assert.match(sent[0]?.[1] ?? '', /^1 message of yours has waited 30 min with no answer: for Lead \(30 min\)\.$/)
    assert.equal(found(minutesLater(30)).length, 1)
    step(minutesLater(45))
    assert.equal(sent.length, 1)
    markReplied(p.talk, delivered, minutesLater(50))
    assert.deepEqual(found(minutesLater(50)), [])
  })

  it('tells the owner again every interval for as long as the message has no answer', () => {
    const message = stored(ids[0] as string, 'Lead', NOW.toISOString())
    createMessage(p.talk, message)
    settle(p.talk, message, { state: 'delivered' })
    for (const at of [30, 60, 149, 150, 270]) step(minutesLater(at))
    assert.equal(sent.length, 3)
  })

  it('does not hand the finding on to the lead\'s silence: the owner is told of it once, by its own notice', () => {
    const message = stored(ids[0] as string, 'Lead', NOW.toISOString())
    createMessage(p.talk, message)
    settle(p.talk, message, { state: 'delivered' })
    const shortSilence = { ...config, alerts: { ...config.alerts!, leadSilentMinutes: 5 } } as Config
    for (const at of [minutesLater(30), minutesLater(40), minutesLater(50)]) {
      saveSnapshot(p, { ...snapshot([issue(7, { status: 'In Progress', assignee: 'SWE1' })]), fetchedAt: at.toISOString() })
      alertStep(p, shortSilence, at, { notify, sessions: fakePorts().sessions, isLiaison: false })
    }
    assert.equal(sent.length, 1)
    assert.equal(Object.keys(readAlertState(p).silent ?? {}).some((key) => key.startsWith(OWNER_UNANSWERED_RULE)), false)
  })
})

describe('the lead that has not answered a message of the owner', () => {
  it('is woken, when it is idle at its prompt and no watch runs, by one line that says so, once', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-owner-woken-')))
    saveSnapshot(p, { ...snapshot([issue(7, { status: 'In Progress', assignee: 'SWE1' })]), fetchedAt: NOW.toISOString() })
    const message = stored(ids[0] as string, 'Lead', minutesAgo(45))
    createMessage(p.talk, message)
    settle(p.talk, message, { state: 'delivered' })
    const said: string[] = []
    const lead: SessionSignal = { sessionId: 'sess-lead', name: config.techlead, state: 'idle', since: minutesAgo(10), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null }
    const woken = { ...config, launch: { tmuxSession: 'lead-session', members: {} } } as unknown as Config
    const ports = fakePorts({ members: { ...fakePorts().members, windows: () => [config.techlead], say: (_session: string, _name: string, text: string) => said.push(text) }, sessions: { find: () => ({ name: null, pid: null }), signals: () => [lead] } })
    assert.match(wakeIdleLead(p, woken, NOW, ports) ?? '', /^scrum-harness: M-OWNER-UNANSWERED: 1 message of the owner has waited 30 minutes or more with no answer: for Lead \(45 min\)\./)
    assert.equal(said.length, 1)
    assert.equal(wakeIdleLead(p, woken, NOW, ports), null)
  })
})
