import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { idleAckRefusal } from '../src/dispatch/idle-ack-work.ts'
import { lintAll } from '../src/findings/lint.ts'
import { paths, writeJson } from '../src/store.ts'
import type { MemberState } from '../src/team/types.ts'
import type { TicketSession } from '../src/tickets/sessions.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const minutesAgo = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const idle = (name: string): MemberState => ({ name, state: 'idle', since: minutesAgo(90) })
// A member on standby is not reported by T-IDLE, so T-READY-WAITS is the finding that speaks for it.
const standby = (...names: readonly string[]) => names.map((name) => ({ name, reason: 'review order', since: minutesAgo(120), by: 'Lead' }))
const next = (number: number, extra: Partial<BoardItem> = {}): BoardItem => issue(number, { status: 'Next', priority: 'high', ...extra })
const configOf = (extra: object = {}): Config => parseConfig({ ...base, techlead: 'Lead', members: ['Alice', 'Red'], ...extra }) as Config

/** The state folders of the teams on one machine, side by side: the team under test, and the others with the Epic each names. */
function machine(others: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'scrum-ready-waits-'))
  for (const [name, epic] of Object.entries(others)) {
    mkdirSync(join(root, name), { recursive: true })
    writeFileSync(join(root, name, 'config.json'), JSON.stringify({ launch: { ticket: { epic } } }))
  }
  const own = join(root, 'agency')
  mkdirSync(own, { recursive: true })
  return own
}

// Epics #1 and #2 are named by other teams; #10 and #11 are the team's own, #50 is a loose issue.
const board = snapshot([
  next(1, { subIssues: 1 }),
  next(2, { subIssues: 1 }),
  next(11, { epic: 'app#1' }),
  next(21, { epic: 'app#2' }),
  next(50),
])
const rules = (config: Config, stateDir: string | undefined, extra: object = {}): readonly string[] =>
  lintAll({ snapshot: board, members: [idle('Alice')], standby: standby('Alice'), acks: [], config, now: NOW, stateDir, ...extra }).active.filter((one) => one.rule === 'T-READY-WAITS').map((one) => one.message)

describe('T-READY-WAITS counts only the work a member of the team could be handed', () => {
  it('leaves out an issue under the Epic of another team on the machine, and still names the loose one', () => {
    const own = machine({ 'epic-1': 'example-org/app#1', 'epic-2': 'app#2' })
    const [message] = rules(configOf(), own)
    assert.match(message ?? '', /while 1 ready issue waits: app#50 \[high\]$/)
  })

  it('raises nothing when all that waits is another team\'s, and raises it for the team\'s own work', () => {
    const own = machine({ 'epic-1': 'example-org/app#1', 'epic-2': 'app#2' })
    const onlyOthers = snapshot([next(1, { subIssues: 1 }), next(2, { subIssues: 1 }), next(11, { epic: 'app#1' }), next(21, { epic: 'app#2' })])
    const context = { snapshot: onlyOthers, members: [idle('Alice')], standby: standby('Alice'), acks: [], config: configOf(), now: NOW, stateDir: own }
    assert.deepEqual(lintAll(context).active.filter((one) => one.rule === 'T-READY-WAITS'), [])
    const withOwn = lintAll({ ...context, snapshot: snapshot([...onlyOthers.items, next(30)]) }).active.filter((one) => one.rule === 'T-READY-WAITS')
    assert.match(withOwn[0]?.message ?? '', /1 ready issue waits: app#30 \[high\]$/, 'an idle member and a ready issue in the team\'s own scope still raise it')
  })

  it('sees no other team without the state directory, and counts everything as before', () => {
    assert.match(rules(configOf(), undefined)[0] ?? '', /3 ready issues wait: app#11 \[high\], app#21 \[high\], app#50 \[high\]$/)
  })

  it('does not count an issue that a running ticket session of the team works on, but counts it when the session has stopped', () => {
    const own = machine({})
    const session = (extra: Partial<TicketSession> = {}): TicketSession => ({ name: 'app-50', ticket: { repo: 'app', number: 50 }, branch: 'ticket/app-50', base: 'main', worktree: '/wt/app-50', startedAt: minutesAgo(200), ...extra })
    assert.deepEqual(rules(configOf(), own, { snapshot: snapshot([next(50)]), ticketSessions: [session()] }), [])
    assert.match(rules(configOf(), own, { snapshot: snapshot([next(50)]), ticketSessions: [session({ deadSince: minutesAgo(10) })] })[0] ?? '', /app#50/)
  })

  it('does not ask a reader on standby to take a ticket, and still asks a reader that is not, and a member on standby who is no reader', () => {
    const own = machine({})
    const config = configOf({ readerGate: { repos: ['example-org/app'], readers: ['Red'], minutes: 30 } })
    const found = (names: readonly string[], onStandby: readonly string[]) =>
      lintAll({ snapshot: snapshot([next(50)]), members: names.map(idle), standby: standby(...onStandby), acks: [], config, now: NOW, stateDir: own }).active.filter((one) => one.rule === 'T-READY-WAITS').map((one) => one.subject)
    assert.deepEqual(found(['Alice', 'Red'], ['Alice', 'Red']), ['Alice'])
    assert.deepEqual(found(['Red'], []).length, 0, 'a reader that is not on standby is reported by T-IDLE, as any member is')
  })

  it('sees no team in a folder that holds a crowd of folders, which is no folder of teams', () => {
    const own = machine({ 'epic-1': 'example-org/app#1' })
    assert.equal(rules(configOf(), own).length, 1)
    for (let n = 0; n < 201; n += 1) mkdirSync(join(own, '..', `other-${n}`))
    assert.match(rules(configOf(), own)[0] ?? '', /3 ready issues wait/, 'the Epic of epic-1 is no longer seen, so its child is counted')
  })

  it('holds the check of a T-IDLE acknowledgement to the same work', () => {
    const own = machine({ 'epic-1': 'example-org/app#1' })
    const p = paths(own)
    const check = (items: readonly BoardItem[], config: Config = configOf()): string | null => {
      saveSnapshot(p, snapshot(items))
      return idleAckRefusal(p, config, 'Alice', NOW)
    }
    assert.equal(check([next(1, { subIssues: 1 }), next(11, { epic: 'app#1' })]), null, 'another team\'s Epic is not work to assign')
    assert.match(check([next(50)]) ?? '', /could take ready work: app#50/)
    writeJson(p.ticketSessions, [{ name: 'app-50', ticket: { repo: 'app', number: 50 }, branch: 'b', base: 'main', worktree: '/w', startedAt: minutesAgo(5) }])
    assert.equal(check([next(50)]), null, 'an item a running session works on is not work to assign')
  })
})
