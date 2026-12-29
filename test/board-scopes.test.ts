import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintScopes } from '../src/board/scope-lint.ts'
import { refreshSnapshot } from '../src/board/snapshot.ts'
import type { Snapshot } from '../src/board/types.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { noteScope, readScopes, scopesPath, teamValuesOf, type ScopeRecord } from '../src/board/scopes.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { paths } from '../src/store.ts'
import type { BoardSource } from '../src/ports/index.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

let shared: string
let state: string
beforeEach(() => {
  shared = mkdtempSync(join(tmpdir(), 'scrum-scopes-'))
  state = join(shared, 'teams', 'web')
  mkdirSync(join(state, 'cache'), { recursive: true })
})

const withTeam = (team?: object): Config => parseConfig({ ...base, ...(team === undefined ? {} : { team }) }) as Config
const source = (key: string | null): BoardSource => ({ shared: key === null ? undefined : { key } }) as unknown as BoardSource
const writeCopy = (key: string, teams: (string | null)[]): void =>
  writeFileSync(join(shared, `board-${key}.json`), JSON.stringify({ version: 1, key, fetchedAt: NOW.toISOString(), board: { items: teams.map((team, number) => ({ repo: 'acme/app', number, ...(team === null ? {} : { team }) })), openIssues: [] } }))
const record = (over: Partial<ScopeRecord> = {}): ScopeRecord => ({ key: 'k', name: 'web', at: NOW.toISOString(), field: 'Team', value: 'web', adoptsUnassigned: false, teams: {}, ...over })
const read = (records: Record<string, ScopeRecord>) => ({ status: 'ok' as const, records: new Map(Object.entries(records)) })
const rules = (found: readonly { readonly rule: string }[]): string[] => found.map((one) => one.rule)

describe('the record of a team\'s scope', () => {
  it('is written at a refresh with the team section, and the team values of the board copy, and read back', () => {
    writeCopy('k', ['web', 'web', 'api', null])
    noteScope(paths(state), withTeam({ field: 'Team', value: 'web', adoptsUnassigned: true }), source('k'), NOW, shared)
    const read = readScopes(shared)
    assert.equal(read.status, 'ok')
    assert.deepEqual(read.status === 'ok' ? read.records.get(state) : null, { key: 'k', name: 'web', at: NOW.toISOString(), field: 'Team', value: 'web', adoptsUnassigned: true, lead: 'TechLead', teams: { web: 2, api: 1 } })
    assert.equal(statSync(scopesPath(shared)).mode & 0o077, 0)
  })

  it('names the unit of the org definition the team is, and a file with a unit that is no text is not read', () => {
    noteScope(paths(state), parseConfig({ ...base, orgUnit: 'web-unit' }) as Config, source('k'), NOW, shared)
    const found = readScopes(shared)
    assert.equal(found.status === 'ok' ? found.records.get(state)?.unit : null, 'web-unit')
    writeFileSync(scopesPath(shared), JSON.stringify({ version: 1, records: { [state]: { ...record(), unit: 5 } } }))
    assert.equal(readScopes(shared).status, 'unreadable')
  })

  it('has null for a team with no team section, and null for a board that is not shared', () => {
    noteScope(paths(state), withTeam(), source(null), NOW, shared)
    const record = readScopes(shared)
    assert.deepEqual(record.status === 'ok' ? [record.records.get(state)?.field, record.records.get(state)?.value, record.records.get(state)?.key] : null, [null, null, null])
  })

  it('keeps the records of the other teams, drops one that is a week old, and renews its own', () => {
    const other = join(shared, 'teams', 'api')
    writeFileSync(scopesPath(shared), JSON.stringify({ version: 1, records: { [other]: record({ name: 'api' }), '/gone': record({ name: 'gone', at: new Date(NOW.getTime() - 8 * 86_400_000).toISOString() }) } }))
    noteScope(paths(state), withTeam({ field: 'Team', value: 'web' }), source('k'), NOW, shared)
    const after = readScopes(shared)
    assert.deepEqual(after.status === 'ok' ? [...after.records.keys()].toSorted() : null, [other, state].toSorted())
    noteScope(paths(state), withTeam({ field: 'Team', value: 'web2' }), source('k'), new Date(NOW.getTime() + 60_000), shared)
    const again = readScopes(shared)
    assert.deepEqual(again.status === 'ok' ? [again.records.size, again.records.get(state)?.value] : null, [2, 'web2'])
  })

  it('writes nothing while another process writes, and leaves what is there: the next refresh writes it', () => {
    const other = join(shared, 'teams', 'api')
    const before = JSON.stringify({ version: 1, records: { [other]: record({ name: 'api' }) } })
    writeFileSync(scopesPath(shared), before)
    writeFileSync(`${scopesPath(shared)}.lock`, String(process.ppid))
    noteScope(paths(state), withTeam({ field: 'Team', value: 'web' }), source('k'), NOW, shared)
    assert.equal(readFileSync(scopesPath(shared), 'utf8'), before)
    rmSync(`${scopesPath(shared)}.lock`)
    noteScope(paths(state), withTeam({ field: 'Team', value: 'web' }), source('k'), NOW, shared)
    const after = readScopes(shared)
    assert.deepEqual(after.status === 'ok' ? [...after.records.keys()].toSorted() : null, [other, state].toSorted())
  })

  it('writes nothing when sharing is off, and leaves a file it cannot read as it is', () => {
    noteScope(paths(state), withTeam(), source('k'), NOW, null)
    assert.equal(readScopes(shared).status, 'missing')
    writeFileSync(scopesPath(shared), '{"version":1,"records":{"x":{"key":3}}}')
    noteScope(paths(state), withTeam(), source('k'), NOW, shared)
    assert.equal(readFileSync(scopesPath(shared), 'utf8'), '{"version":1,"records":{"x":{"key":3}}}')
    assert.equal(readScopes(shared).status, 'unreadable')
    writeFileSync(scopesPath(shared), 'not json')
    assert.equal(readScopes(shared).status, 'unreadable')
    writeFileSync(scopesPath(shared), JSON.stringify({ version: 2, records: {} }))
    assert.equal(readScopes(shared).status, 'unreadable')
  })

  it('counts the values of the team field, leaving out an item with none or an empty one', () => {
    assert.deepEqual(teamValuesOf([{ team: 'web' }, { team: 'web' }, { team: 'api' }, { team: null }, { team: '' }, {}]), { web: 2, api: 1 })
  })
})

describe('how the scopes of the teams that read one board fit together', () => {
  const web = record()
  const api = record({ name: 'api', value: 'api' })
  const none = record({ name: 'plain', field: null, value: null })
  const adopts = record({ name: 'keel', value: 'keel', adoptsUnassigned: true })
  const lint = (own: ScopeRecord, others: Record<string, ScopeRecord>, now: Date = NOW) => lintScopes(read({ '/own': own, ...others }), '/own', now)

  it('says nothing when sharing is off, the board is not shared, or every value is some team\'s', () => {
    assert.deepEqual(lintScopes(null, '/own', NOW), [])
    assert.deepEqual(lint(record({ key: null, teams: { zzz: 3 } }), { '/b': api }), [])
    assert.deepEqual(lint(record({ teams: { web: 2, api: 1 } }), { '/b': api }), [])
  })

  it('M-SCOPE-ORPHAN names a team value that no team has as its scope, with its items', () => {
    const found = lint(record({ teams: { web: 2, ghost: 3, spare: 1 } }), { '/b': api })
    assert.deepEqual(rules(found), ['M-SCOPE-ORPHAN'])
    assert.equal(found[0]?.severity, 'low')
    assert.match(found[0]?.message ?? '', /"ghost" \(3 items\), "spare" \(1 item\)/)
    assert.equal(found[0]?.key, 'M-SCOPE-ORPHAN:team-values:ghost|spare')
    assert.deepEqual(rules(lint(record({ teams: { api: 1 } }), { '/b': api })), [])
    assert.deepEqual(rules(lint(record({ teams: { api: 1 } }), {})), ['M-SCOPE-ORPHAN'])
  })

  it('M-SCOPE-ORPHAN leaves out a team of another board, and a team whose record has stopped being renewed', () => {
    assert.deepEqual(rules(lint(record({ teams: { api: 1 } }), { '/b': record({ key: 'other', value: 'api' }) })), ['M-SCOPE-ORPHAN'])
    const old = new Date(NOW.getTime() - 25 * 3_600_000).toISOString()
    assert.deepEqual(rules(lint(record({ teams: { api: 1 } }), { '/b': record({ value: 'api', at: old }) }, new Date(NOW.getTime()))).toSorted(), ['M-SCOPE-ORPHAN', 'M-SCOPE-UNREAD'])
  })

  it('M-SCOPE-DOUBLE is raised by the team with no section and the team that adopts, when the board copy has team values', () => {
    const teams = { keel: 2 }
    for (const [own, others] of [[adopts, { '/b': none }], [none, { '/b': adopts }], [record({ ...none, teams }), { '/b': adopts }], [record({ ...adopts, teams }), { '/b': none }]] as const) {
      const found = lint(record({ ...own, teams }), others)
      assert.ok(rules(found).includes('M-SCOPE-DOUBLE'), own.name)
    }
    const found = lint(record({ ...none, teams }), { '/b': adopts })
    assert.match(found.find((one) => one.rule === 'M-SCOPE-DOUBLE')?.message ?? '', /by keel \(adoptsUnassigned\) and by plain \(no team section\)/)
    assert.equal(found.find((one) => one.rule === 'M-SCOPE-DOUBLE')?.severity, 'medium')
  })

  it('M-SCOPE-DOUBLE needs both kinds of team, team values in the copy, and a team that is one of the two', () => {
    const teams = { keel: 2 }
    assert.deepEqual(rules(lint(record({ ...none, teams: {} }), { '/b': adopts })), [])
    assert.deepEqual(rules(lint(record({ ...none, teams }), { '/b': record({ ...web, name: 'scoped' }) })).filter((rule) => rule === 'M-SCOPE-DOUBLE'), [])
    assert.deepEqual(rules(lint(record({ ...adopts, teams }), { '/b': record({ ...web, name: 'scoped' }) })).filter((rule) => rule === 'M-SCOPE-DOUBLE'), [])
    assert.deepEqual(rules(lint(record({ ...web, teams }), { '/b': none, '/c': adopts })).filter((rule) => rule === 'M-SCOPE-DOUBLE'), [])
    assert.deepEqual(rules(lint(record({ ...none, teams }), { '/b': record({ ...adopts, key: 'other' }) })).filter((rule) => rule === 'M-SCOPE-DOUBLE'), [])
  })

  it('M-SCOPE-UNREAD says when the file cannot be read, this team has no record or an old one, or another team\'s has stopped', () => {
    const unread = (found: readonly { readonly rule: string; readonly message: string; readonly severity: string }[]) => found.filter((one) => one.rule === 'M-SCOPE-UNREAD')
    assert.match(unread(lintScopes({ status: 'unreadable' }, '/own', NOW))[0]?.message ?? '', /cannot be read/)
    assert.match(unread(lintScopes({ status: 'missing' }, '/own', NOW))[0]?.message ?? '', /has not been recorded yet/)
    assert.match(unread(lintScopes(read({ '/b': api }), '/own', NOW))[0]?.message ?? '', /has not been recorded yet/)
    const hours = (count: number): Date => new Date(NOW.getTime() + count * 3_600_000)
    assert.deepEqual(unread(lint(web, {}, hours(5))), [])
    assert.match(unread(lint(web, {}, hours(7)))[0]?.message ?? '', /recorded 7 hours ago/)
    assert.match(unread(lint(record({ at: hours(20).toISOString() }), { '/b': api }, hours(25))).map((one) => one.message).join('\n'), /The scope of api was last recorded more than a day ago/)
    assert.deepEqual(unread(lint(web, { '/b': api }, hours(5))), [])
    assert.equal(unread(lintScopes({ status: 'unreadable' }, '/own', NOW))[0]?.severity, 'low')
  })

  it('does not run the other two checks on what it cannot read', () => {
    assert.deepEqual(rules(lintScopes({ status: 'unreadable' }, '/own', NOW)), ['M-SCOPE-UNREAD'])
    assert.deepEqual(rules(lintScopes(read({}), '/own', NOW)), ['M-SCOPE-UNREAD'])
  })
})

describe('the refresh writes the record and the lint reads it', () => {
  let previous: string | undefined
  beforeEach(() => {
    previous = process.env.SCRUM_SHARED_DIR
    process.env.SCRUM_SHARED_DIR = shared
  })
  afterEach(() => {
    if (previous === undefined) delete process.env.SCRUM_SHARED_DIR
    else process.env.SCRUM_SHARED_DIR = previous
  })

  const snapshotOf = { items: [], openIssues: [], fetchedAt: NOW.toISOString() } as unknown as Snapshot
  const refresh = () => refreshSnapshot(paths(state), base, NOW, { fetchSnapshot: () => snapshotOf, statusEvents: () => new Map() } as unknown as BoardSource)
  const found = (): string[] => lintAll(loadContext(paths(state), base, NOW, fakePorts().sessions)).active.map((one) => one.rule).filter((rule) => rule.startsWith('M-SCOPE'))

  it('says the team\'s scope was not recorded before its first refresh, and nothing once the refresh has written it', () => {
    assert.deepEqual(found(), ['M-SCOPE-UNREAD'])
    refresh()
    assert.equal(readScopes(shared).status, 'ok')
    assert.deepEqual(found(), [])
  })

  it('says the file cannot be read when it cannot, and the refresh leaves it as it is', () => {
    writeFileSync(scopesPath(shared), 'not json')
    refresh()
    assert.equal(readFileSync(scopesPath(shared), 'utf8'), 'not json')
    assert.deepEqual(found(), ['M-SCOPE-UNREAD'])
  })
})
