import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Snapshot } from '../src/board/types.ts'
import { lintAll } from '../src/findings/lint.ts'
import { close, parseNewRequest } from '../src/requests/model.ts'
import { otherTeamDirs, readOrgRequests } from '../src/requests/org-requests.ts'
import { writeRequest } from '../src/requests/store.ts'
import type { OwnerRequest } from '../src/requests/types.ts'
import { paths } from '../src/store.ts'
import { config, issue, NOW } from './helpers.ts'

const requestFor = (id: string, named: string | undefined): OwnerRequest => {
  const result = parseNewRequest({ title: 'Which way?', ...(named === undefined ? {} : { issue: named }) }, 'TechLead', NOW, id)
  if (!result.ok) throw new Error(result.message)
  return result.value
}

/** An org folder with the teams `own`, `other` and `bare` (no configuration): `<root>/teams/<team>`. */
function org(): { readonly own: string; readonly other: string; readonly bare: string; readonly root: string } {
  const root = mkdtempSync(join(tmpdir(), 'scrum-org-requests-'))
  const make = (name: string, hasConfig: boolean): string => {
    const dir = join(root, 'teams', name)
    mkdirSync(dir, { recursive: true })
    if (hasConfig) writeFileSync(join(dir, 'config.json'), '{}')
    return dir
  }
  return { root, own: make('own', true), other: make('other', true), bare: make('bare', false) }
}

const blocked = { reason: config.reasonJudge, since: '2026-10-07', owner: config.ownerUser, status: config.statuses.next }
const snapshot: Snapshot = { fetchedAt: NOW.toISOString(), items: [issue(14, blocked)], openIssues: [] }
const subjects = (orgRequests: readonly OwnerRequest[]): string[] =>
  lintAll({ snapshot, members: [], acks: [], config, now: NOW, requests: [], orgRequests }).active.filter((one) => one.rule === 'B-JUDGE-NO-REQUEST').map((one) => one.subject)

describe('the requests of the org', () => {
  it('are the requests of this team and of the other teams that have a configuration, beside it under teams', () => {
    const dirs = org()
    writeRequest(paths(dirs.own), requestFor('r-20261008-060000-aaaa', 'app#1'))
    writeRequest(paths(dirs.other), requestFor('r-20261008-060000-bbbb', 'app#2'))
    writeRequest(paths(dirs.bare), requestFor('r-20261008-060000-cccc', 'app#3'))
    assert.deepEqual(otherTeamDirs(paths(dirs.own)), [dirs.other])
    assert.deepEqual(readOrgRequests(paths(dirs.own)).map((one) => one.id).toSorted(), ['r-20261008-060000-aaaa', 'r-20261008-060000-bbbb'])
  })

  it('are only the requests of this team when its directory is not under teams', () => {
    const root = mkdtempSync(join(tmpdir(), 'scrum-org-requests-'))
    const own = join(root, 'own')
    const beside = join(root, 'beside')
    for (const dir of [own, beside]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'config.json'), '{}')
    }
    writeRequest(paths(own), requestFor('r-20261008-060000-aaaa', 'app#1'))
    writeRequest(paths(beside), requestFor('r-20261008-060000-bbbb', 'app#2'))
    assert.deepEqual(otherTeamDirs(paths(own)), [])
    assert.deepEqual(readOrgRequests(paths(own)).map((one) => one.id), ['r-20261008-060000-aaaa'])
  })

  it('clear B-JUDGE-NO-REQUEST when another team of the org filed an open request that names the item, and not when it is closed or names another item', () => {
    const dirs = org()
    const otherTeam = paths(dirs.other)
    assert.deepEqual(subjects(readOrgRequests(paths(dirs.own))), ['app#14'])
    writeRequest(otherTeam, requestFor('r-20261008-060000-bbbb', 'app#99'))
    assert.deepEqual(subjects(readOrgRequests(paths(dirs.own))), ['app#14'])
    writeRequest(otherTeam, close(requestFor('r-20261008-060000-cccc', 'app#14'), 'done', NOW))
    assert.deepEqual(subjects(readOrgRequests(paths(dirs.own))), ['app#14'])
    writeRequest(otherTeam, requestFor('r-20261008-060000-dddd', 'app#14'))
    assert.deepEqual(subjects(readOrgRequests(paths(dirs.own))), [])
  })
})
