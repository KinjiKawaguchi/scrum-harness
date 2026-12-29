import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintEpicTeams } from '../src/board/epic-teams.ts'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { makeFinding } from '../src/findings/types.ts'
import type { OrgReading } from '../src/members/org-check.ts'
import { paths } from '../src/store.ts'
import type { Definition } from '../src/talk/definition.ts'
import { addressTickets, ticketTeam } from '../src/tickets/addressee.ts'
import { epicUnitOf, NO_UNIT } from '../src/tickets/epic-unit.ts'
import { lintTicketTeams } from '../src/tickets/ticket-teams.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const configOf = (extra: object = {}): Config => parseConfig({ ...base, boardTeamField: 'Team', epicTeamName: 'epic-{number}', ...extra }) as Config
const unit = (id: string, hasTeam: boolean) => ({ id, parent: null, head: null, hasTeam, custody: null })
const definition = { org: 'acme', version: 7, units: [unit('web', true), unit('Epic-1538', true), unit('epic-1535', false)], agents: [] } as unknown as Definition
const reading: OrgReading = { kind: 'read', unit: 'web', definition, confirmedAt: null, configChangedAt: null }

const item = (repo: string, number: number, extra: Partial<BoardItem> = {}): BoardItem =>
  ({ kind: 'issue', repo, number, title: `Item ${number}`, state: 'OPEN', author: null, status: null, reason: null, since: null, owner: null, assignee: null, ...extra }) as BoardItem
const epic = (number: number, team: string | null, repo = 'example-org/app'): BoardItem => item(repo, number, { subIssues: 2, team })
const ticket = (number: number, parent: string, team: string | null): BoardItem => item('example-org/app', number, { epic: parent, team })
const rules = (found: readonly { readonly rule: string }[]): string[] => found.map((one) => one.rule)

describe('the unit that carries an Epic by its name', () => {
  it('is the unit that has a team and whose id is the name made from the number of the Epic, without regard to case', () => {
    const unitOf = epicUnitOf(configOf(), reading)
    assert.equal(unitOf(epic(1538, null)), 'Epic-1538')
    assert.equal(unitOf(epic(1538, 'Platforms')), 'Epic-1538')
  })

  it('is none for a unit that has no team, a number no unit is named for, an Epic of another repository, or an item that is no issue', () => {
    const unitOf = epicUnitOf(configOf(), reading)
    assert.equal(unitOf(epic(1535, null)), null)
    assert.equal(unitOf(epic(1, null)), null)
    assert.equal(unitOf(epic(1538, null, 'example-org/other')), null)
    assert.equal(unitOf({ ...epic(1538, null), kind: 'pr' } as BoardItem), null)
  })

  it('is none where no name is configured or the definition is not read', () => {
    assert.equal(epicUnitOf(parseConfig({ ...base, boardTeamField: 'Team' }) as Config, reading)(epic(1538, null)), null)
    assert.equal(epicUnitOf(configOf(), { kind: 'unread', why: 'no definition is kept yet' })(epic(1538, null)), null)
    assert.equal(epicUnitOf(configOf(), null)(epic(1538, null)), null)
  })

  it('is a name with the number once, and is refused by the configuration otherwise', () => {
    for (const name of ['epic-{number}', '{number}-team', 'e{number}']) assert.notEqual(parseConfig({ ...base, epicTeamName: name }), null, name)
    for (const name of ['epic-', '{number}', '{number}{number}', '', 5, null]) assert.equal(parseConfig({ ...base, epicTeamName: name }), null, String(name))
  })
})

describe('an Epic that a unit named for it carries', () => {
  const unitOf = epicUnitOf(configOf(), reading)

  it('is neither without a team nor of an unknown team, whatever its Team value is, and the others still are', () => {
    const items = [epic(1538, null), epic(1538 + 1, null), epic(7, 'ghosts'), epic(8, 'web')]
    assert.deepEqual(rules(lintEpicTeams(items, configOf(), reading, null, NO_UNIT)), ['B-EPIC-NO-TEAM', 'B-EPIC-TEAM-UNKNOWN'])
    const found = lintEpicTeams([epic(1538, null), epic(1539, null)], configOf(), reading, null, unitOf)
    assert.match(found[0]?.message ?? '', /1 open Epic has no Team value on the board: app#1539\./)
    assert.deepEqual(lintEpicTeams([epic(1538, null), epic(1538, 'ghosts')], configOf(), reading, null, unitOf), [])
  })

  it('is the team of its tickets, before the Team value of the Epic', () => {
    const items = [epic(1538, 'Platforms'), ticket(2, 'app#1538', null), ticket(3, 'app#1538', 'web')]
    assert.equal(ticketTeam(items[1] as BoardItem, items), 'Platforms')
    assert.equal(ticketTeam(items[1] as BoardItem, items, unitOf), 'Epic-1538')
    assert.equal(ticketTeam(items[2] as BoardItem, items, unitOf), 'Epic-1538')
  })

  it('is told in the finding of a ticket session, and is not told to the team that is the unit itself', () => {
    const items = [epic(1538, null), ticket(2, 'app#1538', null)]
    const session = { name: 'app-2', ticket: { repo: 'app', number: 2 }, branch: 'b', base: 'main', worktree: '/w', startedAt: '2026-10-08T05:00:00.000Z' }
    const dead = makeFinding({ rule: 'M-TICKET-DEAD', subject: 'app-2', severity: 'high', message: 'The session for app#2 has stopped' })
    const told = addressTickets([dead], [session], { items }, null, null, unitOf)[0]
    assert.equal(told?.team, 'Epic-1538')
    assert.match(told?.message ?? '', /\(for team Epic-1538\)$/)
    assert.equal(addressTickets([dead], [session], { items }, null, 'Epic-1538', unitOf)[0]?.team, undefined)
    assert.equal(addressTickets([dead], [session], { items }, null, null)[0]?.team, undefined)
  })

  it('differs from a ticket that says another team, and the finding names the unit', () => {
    const items = [epic(1538, null), ticket(2, 'app#1538', 'Platforms'), ticket(3, 'app#1538', 'epic-1538')]
    const found = lintTicketTeams(items, configOf(), unitOf)
    assert.deepEqual(found.map((one) => one.subject), ['app#2'])
    assert.match(found[0]?.message ?? '', /its Team is Platforms, but its Epic app#1538 is for Epic-1538\. The ticket reaches the lead of Epic-1538/)
  })

  it('is read in the findings of a refresh', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-epic-unit-'))
    const context = { ...loadContext(paths(dir), configOf(), NOW, fakePorts().sessions), org: reading, snapshot: { fetchedAt: NOW.toISOString(), items: [epic(1538, null), epic(1539, null)], openIssues: [] } }
    const messages = lintAll(context).active.filter((one) => one.rule === 'B-EPIC-NO-TEAM').map((one) => one.message)
    assert.equal(messages.length, 1)
    assert.match(messages[0] ?? '', /app#1539/)
    assert.doesNotMatch(messages[0] ?? '', /app#1538/)
  })
})
