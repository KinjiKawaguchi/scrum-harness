import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Config } from '../src/config.ts'
import type { BoardItem } from '../src/board/types.ts'
import { sessionNameFor } from '../src/tickets/resolve.ts'
import type { TicketSession } from '../src/tickets/sessions.ts'
import { busyMinutesByLabel, minutesText } from '../src/sprint/busy.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { pointsCommand } from '../src/cli-commands.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { recordCompletions } from '../src/sprint/completion.ts'
import { buildRecord } from '../src/sprint/record.ts'
import { formatCompletions, formatPoints } from '../src/sprint/report.ts'
import { lintSprint } from '../src/sprint/rules.ts'
import { pointsSpread, shareOf, spreadText } from '../src/sprint/spread.ts'
import type { StateMark } from '../src/team/state-log.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, historyOf, issue, snapshot } from './helpers.ts'

const config: Config = { ...base, sprint: { checkpoints: ['08:00', '13:00', '21:00'], utcOffset: '+09:00', pointsField: 'Story points', overrunField: 'Overrun', pointBudgets: { '1': 1, '2': 1, '3': 2, '5': 3, '8': 5 } } }
const jst = (text: string) => new Date(`${text}+09:00`)
const NOW = jst('2026-10-30T14:00:00')
const at = (time: string): string => jst(`2026-10-30T${time}`).toISOString()
const mark = (name: string, time: string, state: StateMark['state'], sessionId = `id-${name}`): StateMark => ({ at: at(time), sessionId, name, state })
const doingSince = [{ at: jst('2026-10-29T09:00:00').toISOString(), status: 'In Progress' }]
const doing = (number: number, over: Parameters<typeof issue>[1] = {}) => issue(number, { status: 'In Progress', assignee: 'SWE1', statusEvents: doingSince, points: 3, ...over })
const live = (name: string, state: SessionSignal['state'], time: string): SessionSignal => ({ sessionId: `id-${name}`, name, state, since: at(time), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })

const busy = (marks: readonly StateMark[], signals: readonly SessionSignal[], items: Parameters<typeof busyMinutesByLabel>[0]['items'], sessions: readonly TicketSession[] = [], repos: readonly string[] = config.repos) =>
  busyMinutesByLabel({ marks, signals, items, repos, sessions, now: NOW })

describe('busyMinutesByLabel', () => {
  const items = [doing(42), doing(43), doing(44)]

  it('adds the busy stretches of the session that carries the ticket\'s name, and leaves idle and waiting ones out', () => {
    const marks = [mark('app-42', '09:00', 'busy'), mark('app-42', '09:30', 'idle'), mark('app-42', '10:00', 'busy'), mark('app-42', '10:15', 'waiting'), mark('app-42', '10:30', 'ended')]
    assert.deepEqual([...busy(marks, [], items)], [['app#42', 45]])
  })

  it('counts a stretch that is still going up to now, for a session that is alive', () => {
    const marks = [mark('app-43', '13:00', 'busy')]
    assert.deepEqual([...busy(marks, [live('app-43', 'busy', '13:00')], items)], [['app#43', 60]])
  })

  it('has no entry for an item without such a session, or for the marks of a member', () => {
    const marks = [mark('SWE1', '09:00', 'busy'), mark('SWE1', '10:00', 'ended'), mark('app-42', '09:00', 'busy'), mark('app-42', '09:10', 'ended')]
    const found = busy(marks, [], items)
    assert.deepEqual([...found.keys()], ['app#42'])
    assert.equal(found.get('app#43'), undefined)
  })

  it('counts the time two sessions of the name are busy at once only once', () => {
    const marks = [mark('app-42', '09:00', 'busy', 's1'), mark('app-42', '09:30', 'ended', 's1'), mark('app-42', '09:15', 'busy', 's2'), mark('app-42', '10:00', 'ended', 's2')]
    assert.equal(busy(marks, [], items).get('app#42'), 60)
  })

  describe('for two repositories of the team that have the same name', () => {
    const repos = ['acme/app', 'beta/app']
    const items = [doing(42, { repo: 'acme/app' }), doing(42, { repo: 'beta/app' }), doing(7, { repo: 'acme/app' })]
    const nameOf = (repo: string, number: number): string => sessionNameFor(repos, repo, { repo: 'app', number }) as string

    it('names the session of each the way the launcher does, so one repository\'s busy time is not the other\'s', () => {
      assert.notEqual(nameOf('acme/app', 42), nameOf('beta/app', 42))
      const marks = [mark(nameOf('acme/app', 42), '09:00', 'busy'), mark(nameOf('acme/app', 42), '09:20', 'ended'), mark('app-42', '10:00', 'busy'), mark('app-42', '11:00', 'ended')]
      const found = busy(marks, [], [items[0] as BoardItem], [], repos)
      assert.deepEqual([...found], [['app#42', 20]])
    })

    it('leaves a label that two items share out of the answer, since it cannot say which item the minutes are of', () => {
      const marks = [mark(nameOf('beta/app', 42), '09:00', 'busy'), mark(nameOf('beta/app', 42), '09:20', 'ended'), mark(nameOf('acme/app', 7), '09:00', 'busy'), mark(nameOf('acme/app', 7), '09:05', 'ended')]
      assert.deepEqual([...busy(marks, [], items, [], repos)], [['app#7', 5]])
    })

    it('takes the name from the session record that is of the item\'s repository', () => {
      const record: TicketSession = { name: 'custom-name', ticket: { repo: 'app', number: 42 }, repo: 'beta/app', branch: 'b', base: 'main', worktree: '/w', startedAt: NOW.toISOString() }
      const marks = [mark('custom-name', '09:00', 'busy'), mark('custom-name', '09:40', 'ended')]
      assert.deepEqual([...busy(marks, [], [items[1] as BoardItem], [record], repos)], [['app#42', 40]])
      assert.equal(busy(marks, [], [items[0] as BoardItem], [record], repos).size, 0)
    })
  })

  it('is empty when there are no marks of ticket sessions', () => {
    assert.equal(busy([], [], items).size, 0)
  })
})

describe('minutesText', () => {
  it('says minutes under an hour and hours with the rest above', () => {
    assert.deepEqual([0, 45, 60, 61, 210, 600].map(minutesText), ['0 min', '45 min', '1 h', '1 h 1 min', '3 h 30 min', '10 h'])
  })
})

describe('the spread of points', () => {
  it('counts each value, leaves out an item with no points, and says shares', () => {
    const spread = pointsSpread([{ points: 3 }, { points: 3 }, { points: 3 }, { points: 5 }, { points: 1 }, { points: null }])
    assert.deepEqual(spread, { '1': 1, '3': 3, '5': 1 })
    assert.equal(spreadText(spread), '1 point: 1 (20%), 3 points: 3 (60%), 5 points: 1 (20%)')
    assert.equal(shareOf(spread, 3), 0.6)
    assert.equal(shareOf(spread, 8), 0)
  })

  it('has no text and no share when nothing is estimated', () => {
    assert.equal(spreadText({}), null)
    assert.equal(shareOf({}, 3), 0)
    assert.deepEqual(pointsSpread([{ points: null }]), {})
  })
})

describe('what a record and the findings say beside the checkpoints', () => {
  const busy = new Map([['app#1', 210]])
  const board = snapshot([doing(1), doing(2, { points: 3 }), doing(3, { points: 5 }), doing(4, { points: null })])

  it('keeps the busy minutes of an item and the spread of points in the checkpoint record', () => {
    const record = buildRecord(board, historyOf(), config, jst('2026-10-30T13:00:00'), NOW, busy)
    assert.equal(record.items.find((one) => one.label === 'app#1')?.busyMinutes, 210)
    assert.equal(record.items.find((one) => one.label === 'app#2')?.busyMinutes, undefined)
    assert.deepEqual(record.spread, { '3': 2, '5': 1 })
  })

  it('says the busy time in the overrun, and leaves it out for an item with no session', () => {
    const found = lintSprint(board, historyOf(), config, NOW, busy).filter((one) => one.rule === 'S-POINTS-OVER')
    assert.match(found.find((one) => one.subject === 'app#1')?.message ?? '', /^app#1 has taken 4 checkpoints against 3 points .*\. Its session has been busy for 3 h 30 min$/)
    assert.doesNotMatch(found.find((one) => one.subject === 'app#2')?.message ?? '', /busy/)
  })

  it('says the spread, and the busy time of the items over budget, in the checkpoint notice', () => {
    const record = buildRecord(board, historyOf(), config, jst('2026-10-30T13:00:00'), NOW, busy)
    const notice = lintSprint(board, { ...historyOf(), records: [record] }, config, jst('2026-10-30T14:10:00'), busy).find((one) => one.rule === 'S-CHECKPOINT')
    assert.match(notice?.message ?? '', /app#1 \+2, busy 3 h 30 min/)
    assert.match(notice?.message ?? '', /Points of the In Progress items: 3 points: 2 \(67%\), 5 points: 1 \(33%\)\./)
  })

  it('says nothing of the spread for a record written without it', () => {
    const { spread: _spread, ...old } = buildRecord(board, historyOf(), config, jst('2026-10-30T13:00:00'), NOW)
    const notice = lintSprint(board, { ...historyOf(), records: [old] }, config, jst('2026-10-30T14:10:00')).find((one) => one.rule === 'S-CHECKPOINT')
    assert.match(notice?.message ?? '', /^Recorded checkpoint/)
    assert.doesNotMatch(notice?.message ?? '', /Points of the In Progress/)
  })
})

describe('scrum points', () => {
  const board = snapshot([doing(1), doing(2, { points: 3 }), doing(3, { points: 5 })])

  it('shows the busy time after the checkpoints, and the spread of the In Progress issues below the table', () => {
    const text = formatPoints(board, historyOf(), config, NOW, [], new Map([['app#1', 210]]))
    const rows = text.split('\n')
    assert.match(rows.find((line) => line.startsWith('app#1\t')) ?? '', /^app#1\t3\t2\t4 \(busy 3 h 30 min\)\t\+2\t/)
    assert.match(rows.find((line) => line.startsWith('app#2\t')) ?? '', /^app#2\t3\t2\t4\t\+2\t/)
    assert.ok(rows.includes('Points of the In Progress issues: 3 points: 2 (67%), 5 points: 1 (33%)'))
  })

  it('shows the spread of the finished issues, one for each issue, and the busy time of each', () => {
    const done = (label: string, points: number, busyMinutes?: number) => ({ label, points, budget: 2, effort: 2, ...(busyMinutes === undefined ? {} : { busyMinutes }), detectedAt: '2026-10-30T00:00:00.000Z', status: 'Done', exact: true })
    const records = [done('app#7', 3, 90), done('app#8', 3), done('app#9', 1), { ...done('app#9', 5), detectedAt: '2026-10-31T00:00:00.000Z' }]
    const text = formatPoints(board, historyOf(), config, NOW, records)
    assert.ok(text.split('\n').includes('Points of the finished issues: 3 points: 2 (67%), 5 points: 1 (33%)'))
    assert.match(formatCompletions(records).join('\n'), /app#7\t3\t2\t2 \(busy 1 h 30 min\)/)
    assert.match(formatCompletions(records).join('\n'), /app#8\t3\t2\t2\t/)
  })
})

describe('the completion record', () => {
  it('keeps the busy minutes of the finished issue\'s ticket session', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-busy-completion-')))
    mkdirSync(dirname(p.memberStates), { recursive: true })
    writeFileSync(p.memberStates, [mark('app-1', '09:00', 'busy'), mark('app-1', '10:00', 'ended')].map((one) => `${JSON.stringify(one)}\n`).join(''))
    const events = [{ at: jst('2026-10-29T09:00:00').toISOString(), status: 'In Progress' }, { at: jst('2026-10-30T13:50:00').toISOString(), status: 'Done' }]
    const done = recordCompletions(p, snapshot([doing(1)]), snapshot([issue(1, { status: 'Done', points: 3 })]), config, NOW, () => new Map([['app#1', events]]))
    assert.equal(done[0]?.busyMinutes, 60)
    assert.equal(recordCompletions(p, snapshot([doing(2)]), snapshot([issue(2, { status: 'Done', points: 3 })]), config, NOW, () => new Map([['app#2', events]]))[0]?.busyMinutes, undefined)
  })
})

describe('the command scrum points', () => {
  it('reads the busy time of the ticket sessions from the state marks', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-busy-command-')))
    mkdirSync(dirname(p.memberStates), { recursive: true })
    // The command takes the time from the clock, so the marks are of the last hours.
    const hoursAgo = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString()
    const marks: readonly StateMark[] = [{ at: hoursAgo(3), sessionId: 'id-1', name: 'app-1', state: 'busy' }, { at: hoursAgo(2), sessionId: 'id-1', name: 'app-1', state: 'ended' }]
    writeFileSync(p.memberStates, marks.map((one) => `${JSON.stringify(one)}\n`).join(''))
    saveSnapshot(p, snapshot([doing(1)]))
    assert.match(pointsCommand(p, config), /^app#1\t3\t2\t\d+ \(busy 1 h\)\t/m)
  })
})

describe('the overrun finding of a team', () => {
  it('says the busy time of the ticket session when the context is read from the state marks', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-busy-lint-')))
    mkdirSync(dirname(p.memberStates), { recursive: true })
    writeFileSync(p.memberStates, [mark('app-1', '09:00', 'busy'), mark('app-1', '10:30', 'ended')].map((one) => `${JSON.stringify(one)}\n`).join(''))
    const board = { ...snapshot([doing(1)]), fetchedAt: NOW.toISOString() }
    const context = loadContext(p, config, NOW, fakePorts().sessions, board)
    assert.equal(context.busyMinutes?.get('app#1'), 90)
    const over = lintAll(context).active.find((one) => one.rule === 'S-POINTS-OVER')
    assert.match(over?.message ?? '', /Its session has been busy for 1 h 30 min$/)
  })
})
