import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { ticketTeam } from '../src/tickets/addressee.ts'
import { lintTicketTeams } from '../src/tickets/ticket-teams.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const whole = parseConfig({ ...base, boardTeamField: 'Team' }) as Config

const item = (repo: string, number: number, extra: Partial<BoardItem> = {}): BoardItem =>
  ({ kind: 'issue', repo, number, title: `Item ${number}`, state: 'OPEN', author: null, status: null, reason: null, since: null, owner: null, assignee: null, ...extra }) as BoardItem
const epic = (number: number, team: string | null): BoardItem => item('app', number, { subIssues: 2, team })
const ticket = (number: number, parent: string, team: string | null): BoardItem => item('app', number, { epic: parent, team })
const lines = (items: readonly BoardItem[], config: Config = whole): string[] => lintTicketTeams(items, config).map((one) => `${one.rule} ${one.severity} ${one.subject}`)

describe('the Team of a ticket and of its Epic', () => {
  it('differ where the ticket says another team than its Epic: the ticket reaches the Epic\'s team, and the finding says so', () => {
    const items = [epic(1, 'web'), ticket(2, 'app#1', 'api')]
    assert.deepEqual(lines(items), ['B-TICKET-TEAM-DIFFERS medium app#2'])
    const message = lintTicketTeams(items, whole)[0]?.message ?? ''
    assert.match(message, /^app#2: its Team is api, but its Epic app#1 is for web\. The ticket reaches the lead of web/)
    assert.equal(ticketTeam(items[1] as BoardItem, items), 'web')
  })

  it('is told without regard to case or the spaces around a value, and not where the two are the same team', () => {
    assert.deepEqual(lines([epic(1, 'web'), ticket(2, 'app#1', 'WEB'), ticket(3, 'app#1', ' web ')]), [])
  })

  it('is not asked where the ticket has no Team value, or where the Epic has none, or where the Epic is not on the board', () => {
    assert.deepEqual(lines([epic(1, 'web'), ticket(2, 'app#1', null), ticket(3, 'app#1', '')]), [])
    assert.deepEqual(lines([epic(1, null), ticket(2, 'app#1', 'api')]), [])
    assert.deepEqual(lines([ticket(2, 'app#9', 'api')]), [])
  })

  it('is told for every such ticket, one finding each, and not for a closed ticket or a pull request', () => {
    const closed = { ...ticket(4, 'app#1', 'api'), state: 'CLOSED' } as BoardItem
    const pull = { ...ticket(5, 'app#1', 'api'), kind: 'pr' } as BoardItem
    assert.deepEqual(lines([epic(1, 'web'), ticket(2, 'app#1', 'api'), ticket(3, 'app#1', 'ops'), closed, pull]), ['B-TICKET-TEAM-DIFFERS medium app#2', 'B-TICKET-TEAM-DIFFERS medium app#3'])
  })

  it('is told where the Epic named is two items of different teams (a short repository name of two owners): the ticket reaches no Epic\'s team, but that which started its session', () => {
    const items = [item('one/app', 1, { subIssues: 1, team: 'web' }), item('two/app', 1, { subIssues: 1, team: 'api' }), ticket(2, 'app#1', 'web')]
    assert.deepEqual(lines(items), ['B-TICKET-TEAM-DIFFERS medium app#2'])
    const message = lintTicketTeams(items, whole)[0]?.message ?? ''
    assert.match(message, /Epic app#1 is on the board more than once, for different teams: one\/app#1 \(web\) and two\/app#1 \(api\)/)
    assert.match(message, /reaches the lead of the team that started its session/)
    assert.equal(ticketTeam(items[2] as BoardItem, items), null)
  })

  it('is told where one of the two Epics of that name has no team, and not where both are for the same team', () => {
    assert.deepEqual(lines([item('one/app', 1, { subIssues: 1, team: 'web' }), item('two/app', 1, { subIssues: 1, team: null }), ticket(2, 'app#1', null)]), ['B-TICKET-TEAM-DIFFERS medium app#2'])
    assert.deepEqual(lines([item('one/app', 1, { subIssues: 1, team: 'web' }), item('two/app', 1, { subIssues: 1, team: 'Web' }), ticket(2, 'app#1', null)]), [])
  })

  it('is said by a team that reads the whole board with the Team field, or one of its own that adopts the items with no value, and by no other', () => {
    const items = [epic(1, 'web'), ticket(2, 'app#1', 'api')]
    const own = (adoptsUnassigned: boolean): Config => parseConfig({ ...base, team: { field: 'Team', value: 'web', adoptsUnassigned } }) as Config
    assert.deepEqual(lines(items, parseConfig({ ...base }) as Config), [])
    assert.deepEqual(lines(items, own(false)), [])
    assert.deepEqual(lines(items, own(true)), ['B-TICKET-TEAM-DIFFERS medium app#2'])
    assert.deepEqual(lintTicketTeams(null, whole), [])
  })

  it('is among the findings of a refresh', () => {
    const state = mkdtempSync(join(tmpdir(), 'scrum-ticket-teams-'))
    const items = [epic(1, 'web'), ticket(2, 'app#1', 'api')]
    const context = { ...loadContext(paths(state), whole, NOW, fakePorts().sessions), snapshot: { fetchedAt: NOW.toISOString(), items, openIssues: [] } }
    assert.ok(lintAll(context).active.some((one) => one.rule === 'B-TICKET-TEAM-DIFFERS'))
  })
})
