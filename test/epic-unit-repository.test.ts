import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { lintEpicTeams } from '../src/board/epic-teams.ts'
import type { BoardItem } from '../src/board/types.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import type { OrgReading } from '../src/members/org-check.ts'
import { tellTicketLeads } from '../src/otherteams/ticket-leads.ts'
import type { AgentMessageSend } from '../src/ports/index.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import type { Definition } from '../src/talk/definition.ts'
import { epicUnitOf } from '../src/tickets/epic-unit.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const configOf = (extra: object = {}): Config => parseConfig({ ...base, boardTeamField: 'Team', epicTeamName: 'epic-{number}', ...extra }) as Config
const unit = (id: string, hasTeam: boolean) => ({ id, parent: null, head: null, hasTeam, custody: null })
const definition = { org: 'acme', version: 7, units: [unit('web', true), unit('epic-100', true), unit('epic-101', false)], agents: [] } as unknown as Definition
const reading: OrgReading = { kind: 'read', unit: 'web', definition, confirmedAt: null, configChangedAt: null }
const epic = (repo: string, number: number, team: string | null): BoardItem => ({ ...issue(number, { team }), repo, subIssues: 2 }) as BoardItem

describe('the unit that carries an Epic, by the repository', () => {
  it('is none for an Epic of another repository', () => {
    assert.equal(epicUnitOf(configOf(), reading)(epic('example-org/other', 100, null)), null)
  })
  it('is none for an Epic of a repository of another owner that has the same short name', () => {
    assert.equal(epicUnitOf(configOf(), reading)(epic('another-org/app', 100, null)), null)
  })
  it('leaves the Epic of the other owner named by B-EPIC-NO-TEAM', () => {
    const found = lintEpicTeams([epic('another-org/app', 100, null)], configOf(), reading, null, epicUnitOf(configOf(), reading))
    assert.deepEqual(found.map((one) => one.rule), ['B-EPIC-NO-TEAM'])
  })
  it('does not count a unit with no team as a team', () => {
    assert.equal(epicUnitOf(configOf(), reading)(epic('example-org/app', 101, null)), null)
    const found = lintEpicTeams([epic('example-org/app', 101, null), epic('example-org/app', 101, 'epic-101')], configOf(), reading, null, epicUnitOf(configOf(), reading))
    assert.deepEqual(found.map((one) => one.rule), ['B-EPIC-NO-TEAM', 'B-EPIC-TEAM-UNKNOWN'])
  })
})

let previous: string | undefined
let root: string
let shared: string
let own: Paths
let web: Paths
let epicTeam: Paths
beforeEach(() => {
  previous = process.env.SCRUM_SHARED_DIR
  root = mkdtempSync(join(tmpdir(), 'scrum-epic-unit-'))
  shared = join(root, 'shared')
  mkdirSync(shared, { recursive: true })
  process.env.SCRUM_SHARED_DIR = shared
  own = paths(join(root, 'own'))
  web = paths(join(root, 'web'))
  epicTeam = paths(join(root, 'epic'))
  for (const p of [own, web, epicTeam]) mkdirSync(join(p.dir, 'cache'), { recursive: true })
})
afterEach(() => {
  if (previous === undefined) delete process.env.SCRUM_SHARED_DIR
  else process.env.SCRUM_SHARED_DIR = previous
})
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const record = (over: object) => ({ key: 'k', name: 'x', at: NOW.toISOString(), field: null, value: null, adoptsUnassigned: false, teams: {}, ...over })
function seen(p: Paths, name: string): void {
  mkdirSync(dirname(p.memberStates), { recursive: true })
  writeFileSync(p.memberStates, `${JSON.stringify({ at: ago(10), sessionId: `s-${name}`, name, state: 'busy' })}\n`)
}

/** The finding of a dead ticket under the Epic 100, addressed as lintAll does with the definition read, and whom a refresh tells. */
function addressed(cfg: Config, team: string | null): readonly (string | undefined)[] {
  const items = [issue(100, { team, subIssues: 1, status: 'Next' }), issue(1, { team: null, epic: 'app#100', status: 'In Progress' })]
  saveSnapshot(own, { ...snapshot(items), fetchedAt: NOW.toISOString() })
  writeJson(own.ticketSessions, [{ name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'b', base: 'main', worktree: '/w', startedAt: ago(300), deadSince: ago(20), deadReason: 'refused' }])
  const context = { ...loadContext(own, cfg, NOW, fakePorts().sessions), org: reading }
  return lintAll(context).active.filter((one) => one.rule === 'M-TICKET-DEAD').map((one) => one.team)
}

describe('whom a finding is addressed to', () => {
  it('is the board value without the name, and the unit with it', () => {
    assert.deepEqual(addressed(configOf({ epicTeamName: undefined }), 'web'), ['web'])
    assert.deepEqual(addressed(configOf(), 'web'), ['epic-100'])
  })
})

export { epicTeam, record, seen, shared, tellTicketLeads, web }
export type { AgentMessageSend }
