import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { refreshSnapshot } from '../src/board/snapshot.ts'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { paths, readJson } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { staffingWaits, readyUnassigned, type ReadySince } from '../src/team/staffing.ts'
import { EVERY_ISSUE, ticketScope } from '../src/tickets/scope.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString()
const ready = (number: number, extra: Partial<BoardItem> = {}): BoardItem => issue(number, { status: 'Next', priority: 'high', ...extra })
const configOf = (ticket: object): Config =>
  parseConfig({
    ...base,
    techlead: 'Lead',
    members: ['Alice'],
    launch: {
      tmuxSession: 'team',
      defaults: { model: 'model-a' },
      members: { Lead: { dir: '/tmp' }, Alice: { dir: '/tmp' } },
      mcp: { command: '/bin/agency', org: 'acme', team: 'app' },
      ticket: { worktrees: '/tmp/tickets', repos: { 'example-org/app': '/tmp/app' }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'], dispatch: { machine: 'box', as: 'Alice' }, ...ticket },
    },
  }) as Config

/** The state folders of teams side by side, each with the Epic its configuration names. */
const machine = (epics: Readonly<Record<string, string | null>>): Readonly<Record<string, string>> => {
  const root = mkdtempSync(join(tmpdir(), 'scrum-staffing-scope-'))
  return Object.fromEntries(
    Object.entries(epics).map(([name, epic]) => {
      const dir = join(root, name)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'config.json'), JSON.stringify(epic === null ? {} : { launch: { ticket: { epic } } }))
      return [name, dir]
    }),
  )
}

// Two Epics on one board, a child of a child, a third Epic's child, and a loose issue.
const board = snapshot([
  ready(1, { subIssues: 2 }),
  ready(2, { subIssues: 1 }),
  ready(3, { subIssues: 1 }),
  ready(11, { epic: 'app#1', subIssues: 1 }),
  ready(12, { epic: 'app#11' }),
  ready(21, { epic: 'app#2' }),
  ready(31, { epic: 'app#3' }),
  ready(99),
])
const everySince: ReadySince = Object.fromEntries([1, 2, 11, 12, 21, 31, 99].map((number) => [`app#${number}`, hoursAgo(30)]))
const numbers = (items: readonly BoardItem[]): readonly (number | null)[] => items.map((item) => item.number)

describe('the work that waits for members is the work a team\'s tickets could take', () => {
  it('counts for each Epic team only the children of its own Epic: not another Epic\'s, not a third\'s, not the loose issue', () => {
    const dirs = machine({ 'epic-1': 'example-org/app#1', 'epic-2': 'example-org/app#2' })
    const first = configOf({ epic: 'example-org/app#1' })
    const second = configOf({ epic: 'example-org/app#2' })
    assert.deepEqual(numbers(readyUnassigned(board, first, ticketScope(first.launch?.ticket, dirs['epic-1']))), [12])
    assert.deepEqual(numbers(readyUnassigned(board, second, ticketScope(second.launch?.ticket, dirs['epic-2']))), [21])
    const waits = staffingWaits(board, [], second, ticketScope(second.launch?.ticket, dirs['epic-2']), everySince, NOW)
    assert.deepEqual(numbers(waits.map((wait) => wait.item)), [21], 'the wait of the other Epic\'s issues is not this team\'s')
  })

  it('counts every ready issue for a team that is not made for one Epic, and for one that routes by `epics`', () => {
    const plain = configOf({})
    assert.deepEqual(numbers(readyUnassigned(board, plain, ticketScope(plain.launch?.ticket, undefined))), [12, 21, 31, 99])
    const routed = configOf({ epic: 'example-org/app#1', epics: { 'example-org/app#2': 'Alice' } })
    assert.equal(ticketScope(routed.launch?.ticket, undefined), EVERY_ISSUE)
  })

  it('counts nothing for an Epic that another team on the machine names too, since neither starts a ticket of it', () => {
    const dirs = machine({ 'epic-1': 'example-org/app#1', 'epic-400': 'app#1', 'epic-2': 'example-org/app#2' })
    const first = configOf({ epic: 'example-org/app#1' })
    const second = configOf({ epic: 'example-org/app#2' })
    assert.deepEqual(readyUnassigned(board, first, ticketScope(first.launch?.ticket, dirs['epic-1'])), [])
    assert.deepEqual(numbers(readyUnassigned(board, second, ticketScope(second.launch?.ticket, dirs['epic-2']))), [21], 'a team that names its Epic alone is counted as before')
  })

  it('cannot see a team that keeps its state elsewhere, and then counts the children of the Epic', () => {
    const first = configOf({ epic: 'example-org/app#1' })
    assert.deepEqual(numbers(readyUnassigned(board, first, ticketScope(first.launch?.ticket, undefined))), [12])
  })
})

describe('where the scope is applied', () => {
  const epicTwo = configOf({ epic: 'example-org/app#2' })

  it('records only the children of its Epic as ready, when the board is read', () => {
    const p = paths(machine({ 'epic-2': 'example-org/app#2' })['epic-2'] ?? '')
    refreshSnapshot(p, epicTwo, NOW, { fetchSnapshot: () => board, statusEvents: () => new Map() })
    assert.deepEqual(Object.keys(readJson<ReadySince>(p.readySince, {})), ['app#21'])
  })

  it('says needsMembers in the view for its own Epic\'s issues only', () => {
    const p = paths(machine({ 'epic-2': 'example-org/app#2' })['epic-2'] ?? '')
    refreshSnapshot(p, epicTwo, NOW, { fetchSnapshot: () => board, statusEvents: () => new Map() })
    const input = JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view' })
    const deps = { p, config: epicTwo, now: new Date(NOW.getTime() + 30 * 3_600_000), ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
    const view = (JSON.parse(runRuntime(input, deps).stdout) as { result: { needsMembers?: { issues: { ref: string }[] } } }).result
    assert.deepEqual(view.needsMembers?.issues.map((one) => one.ref), ['app#21'])
  })
})
