import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ledgerTeamOf } from '../src/adapters/github/index.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { config as base } from './helpers.ts'
import { world } from './talk-fixture.ts'

const configOf = (extra: object): Config => parseConfig({ ...base, techlead: 'Lead', members: [], ...extra }) as Config

describe('the team a GraphQL call is recorded under', () => {
  it('is the unit of the team in the org when the board has no value for the team, so that an Epic team is told apart', () => {
    assert.equal(ledgerTeamOf(configOf({ runtime: { talk: { enabled: true, rootKey: world().root.publicKey, owner: 'o', org: 'acme', team: 'epic-808' } } })), 'epic-808')
  })

  it('is the value on the board when there is one, and none for a team that names neither', () => {
    assert.equal(ledgerTeamOf(configOf({ team: { field: 'Team', value: 'Harness' }, runtime: { talk: { enabled: true, rootKey: world().root.publicKey, owner: 'o', org: 'acme', team: 'epic-808' } } })), 'Harness')
    assert.equal(ledgerTeamOf(configOf({})), '')
  })
})
