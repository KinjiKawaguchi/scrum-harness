import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatchOnce } from '../src/dispatch/once.ts'
import { formatReport, memberReport } from '../src/members/list.ts'
import { homeNote, memberHomes } from '../src/members/other-teams.ts'
import { paths } from '../src/store.ts'
import { dispatchPorts } from './fake-ports.ts'
import { config } from './helpers.ts'

/** A folder of teams: `mine` and the others, each with a configuration that names its lead and members. */
function teams(others: Readonly<Record<string, unknown>>): string {
  const parent = mkdtempSync(join(tmpdir(), 'scrum-homes-'))
  for (const [name, body] of [['mine', { techlead: 'Lead', members: ['SWE1'] }], ...Object.entries(others)] as const) {
    mkdirSync(join(parent, name))
    writeFileSync(join(parent, name, 'config.json'), typeof body === 'string' ? body : JSON.stringify(body))
  }
  return join(parent, 'mine')
}

describe('the team a name outside the configuration belongs to', () => {
  it('names the other team of this machine whose configuration lists the name, for its lead and its members', () => {
    const homes = memberHomes(teams({ epic1: { techlead: 'Boss', members: ['Ann', 'Bob'] } }))
    assert.deepEqual([...homes], [['Boss', 'epic1'], ['Ann', 'epic1'], ['Bob', 'epic1']])
  })

  it('leaves out this team itself, a folder with no readable configuration, and a name the first team already has', () => {
    const homes = memberHomes(teams({ a: { techlead: 'X', members: ['Ann'] }, b: { techlead: 'Y', members: ['Ann'] }, broken: '{not json' }))
    assert.deepEqual([...homes].sort(), [['Ann', 'a'], ['X', 'a'], ['Y', 'b']])
    assert.equal(homes.has('SWE1'), false)
  })

  it('says whose it is in the drift of `scrum member list`, and nothing for a name no team lists', () => {
    const homes = new Map([['Ann', 'epic1']])
    const text = formatReport(memberReport(config, ['Ann', 'Stray'], []), [], new Map(), new Map(), [], new Map(), [], true, new Map(), homes)
    assert.match(text, /running but not in the configuration: Ann \(a member of the team epic1: its lead hands it work, not this team\)/)
    assert.match(text, /running but not in the configuration: Stray$/m)
    assert.equal(homeNote(homes, 'Stray'), '')
  })

  it('tells `scrum dispatch --once` that its lead hands the work, in place of saying the activity cannot be read', () => {
    const stateDir = teams({ epic1: { techlead: 'Boss', members: ['Ann'] } })
    const enabled = { ...config, dispatch: { enabled: true, baseBranch: 'develop', skipLabels: [], utcOffset: '+09:00', notes: [], members: ['Ann'] } }
    const [result] = dispatchOnce(paths(stateDir), enabled, new Date(), dispatchPorts(enabled, () => undefined, () => null), ['Ann'])
    assert.match(result?.reason ?? '', /a member of the team epic1, not of this one: its lead hands it work/)
    const [stray] = dispatchOnce(paths(stateDir), enabled, new Date(), dispatchPorts(enabled, () => undefined, () => null), ['Nobody'])
    assert.match(stray?.reason ?? '', /cannot read the session activity/)
  })
})
