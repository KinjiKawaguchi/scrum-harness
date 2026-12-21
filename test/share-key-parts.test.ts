import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { itemNodeSelection } from '../src/adapters/github/item-node.ts'
import { shareKey, shareKeyParts } from '../src/adapters/github/project-board.ts'
import { graphqlCommand } from '../src/cli-commands.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { config as base, NOW } from './helpers.ts'

const configOf = (extra: object = {}): Config => parseConfig({ ...base, techlead: 'Lead', members: [], ...extra }) as Config

const changes: readonly (readonly [string, object])[] = [
  ['dispatch', { dispatch: { enabled: true, orderField: 'Order' } }],
  ['alerts', { alerts: { enabled: true } }],
  ['areas', { launch: { tmuxSession: 't', defaults: {}, members: {}, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: 'W', areas: { ui: 'Lead' } } } }],
  ['team', { team: { field: 'Team', value: 'Harness' } }],
  ['repos', { repos: ['example-org/app', 'example-org/other'] }],
]

describe('what the shared board copy\'s key is made of', () => {
  it('says, for every change that moves the key, which part moved, and keeps the values themselves out of it', () => {
    const plain = configOf()
    let keyMoved = 0
    for (const [name, extra] of changes) {
      const changed = configOf(extra)
      const moved = Object.entries(shareKeyParts(changed)).filter(([part, value]) => shareKeyParts(plain)[part] !== value).map(([part]) => part)
      if (shareKey(changed) !== shareKey(plain)) assert.notDeepEqual(moved, [], `${name} moves the key, so a part must say so`)
      else assert.equal(shareKeyParts(changed).query, shareKeyParts(plain).query, `${name} does not move the key, so what is asked is the same`)
      keyMoved += shareKey(changed) !== shareKey(plain) ? 1 : 0
    }
    assert.ok(keyMoved >= 3, 'most of the changes do move the key')
    assert.equal(JSON.stringify(shareKeyParts(plain)).includes(plain.projectId), false)
    assert.deepEqual(Object.entries(shareKeyParts(plain)).filter(([part, value]) => part !== 'query' && /^[0-9a-f]{6}$/.test(value) === false && value !== 'yes' && value !== 'no'), [])
  })

  it('is shown by scrum graphql under the key, so that teams whose keys differ can be compared', () => {
    const text = graphqlCommand({ shared: { key: 'k1', keyParts: { project: 'aaaaaa', dispatch: 'no' }, readWhole: () => { throw new Error('no read') }, scope: () => { throw new Error('no scope') } } }, NOW, null)
    assert.match(text, /\n\nThe board copy this team shares: k1\n {2}made of project=aaaaaa dispatch=no$/)
    assert.doesNotMatch(graphqlCommand({}, NOW, null), /shares/)
  })

  it('is the same for a team that owns part of the board and one that only reads the board\'s team field, so that they read one copy', () => {
    const owner = configOf({ team: { field: 'Team', value: 'Harness' } })
    const reader = configOf({ boardTeamField: 'Team' })
    assert.equal(shareKey(reader), shareKey(owner))
    assert.notEqual(shareKey(configOf()), shareKey(owner), 'a team that reads no team field is on its own copy')
    assert.match(itemNodeSelection(reader), /team: fieldValueByName\(name:"Team"\)/)
    assert.equal(reader.team, undefined, 'it owns no part of the board: nothing is scoped by it')
  })

  it('takes a name for the field and nothing else', () => {
    for (const bad of ['', '  ', 3, null, ['Team']]) assert.equal(parseConfig({ ...base, techlead: 'Lead', members: [], boardTeamField: bad }), null, JSON.stringify(bad))
  })
})
