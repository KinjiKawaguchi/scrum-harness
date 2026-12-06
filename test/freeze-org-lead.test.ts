import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import { freezeCommand, freezeRoute, isOrgLead, readFreeze, type FreezeEvent } from '../src/freeze/freeze.ts'
import { parseFreeze } from '../src/freeze/leads.ts'
import { paths, type Paths } from '../src/store.ts'
import { baseName } from '../src/usage/attribution.ts'
import { config as base, NOW } from './helpers.ts'

const withLeads = (leads: unknown): Config => {
  const freeze = parseFreeze({ leads })
  return { ...base, techlead: 'TechLead', members: ['SWE1'], ...(freeze === undefined ? {} : { freeze }) }
}
const config = withLeads(['Boss'])

let p: Paths
let events: FreezeEvent[]
beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-freeze-lead-')))
  events = []
})
const run = (caller: string, change: { off?: boolean; reason?: string }, on: Config = config) =>
  freezeCommand(p.freeze, on, { off: change.off === true, ...(change.reason === undefined ? {} : { reason: change.reason }), caller, record: (event) => void events.push(event) }, NOW)

describe('an org lead listed in freeze.leads', () => {
  it('sets, shows and lifts the freeze of a team that is not its own, and it is written who did it', () => {
    const set = run('Boss', { reason: 'the release is cut' })
    assert.match(set, /^Frozen: no new work \(the release is cut\), set by Boss \(org lead\) since /)
    assert.equal(readFreeze(p.freeze)?.by, 'Boss (org lead)')
    assert.match(run('Boss', {}), /set by Boss \(org lead\)/)
    assert.equal(run('Boss', { off: true }), 'Freeze ended by Boss (org lead): members are handed work again')
    assert.equal(readFreeze(p.freeze), null)
    assert.deepEqual(events.map((event) => [event.action, event.by, event.route]), [['set', 'Boss (org lead)', 'org-lead'], ['lifted', 'Boss (org lead)', 'org-lead']])
  })

  it('is known by its name, not by the number a second session adds to it', () => {
    assert.match(run('Boss (2)', { reason: 'x' }), /set by Boss \(2\) \(org lead\)/)
  })

  it('does not change what the team\'s own lead and a person at a terminal do: their names are written as they were', () => {
    run('TechLead', { reason: 'a' })
    assert.equal(readFreeze(p.freeze)?.by, 'TechLead')
    run('', { reason: 'b' })
    assert.equal(readFreeze(p.freeze)?.by, 'terminal')
    assert.deepEqual(events.map((event) => [event.by, event.route]), [['TechLead', 'lead'], ['terminal', 'terminal']])
    const listedLead = withLeads(['TechLead'])
    assert.equal(freezeRoute('TechLead', listedLead), 'lead', 'the team\'s own lead is a lead before it is an org lead')
  })
})

describe('a session that is neither the team\'s lead nor listed', () => {
  it('is refused with the same message, and nothing is written or recorded', () => {
    for (const caller of ['SWE1', 'Stranger', 'boss', 'Boss2', 'Bo']) {
      assert.match(run(caller, { reason: 'x' }), new RegExp(`^only the lead \\(TechLead\\) freezes or unfreezes the team; this session is ${caller}$`), caller)
      assert.match(run(caller, { off: true }), /^only the lead/, caller)
    }
    assert.equal(readFreeze(p.freeze), null)
    assert.deepEqual(events, [])
    run('Boss', { reason: 'x' })
    assert.match(run('SWE1', { off: true }), /^only the lead/)
    assert.equal(readFreeze(p.freeze)?.by, 'Boss (org lead)', 'a refused session does not lift it')
  })

  it('is refused with no list at all, and with a list that cannot be read', () => {
    for (const leads of [undefined, [], 'Boss', { 0: 'Boss' }, 7, null, [7, null, {}]]) assert.equal(freezeRoute('Boss', withLeads(leads)), null, JSON.stringify(leads))
    assert.equal(parseFreeze('Boss'), undefined)
    assert.equal(parseFreeze(null), undefined)
    assert.equal(parseFreeze({}), undefined)
  })

  it('is refused when it has no name, so a blank entry of the list admits nobody: only a person at a terminal has no name', () => {
    const blanks = withLeads(['', '   ', 'Boss'])
    assert.deepEqual(blanks.freeze?.leads, ['Boss'])
    for (const caller of [' ', '   ', '\t', ' (2)']) {
      assert.equal(isOrgLead(caller, blanks), false, JSON.stringify(caller))
      assert.equal(freezeRoute(caller, blanks), null, JSON.stringify(caller))
      assert.match(run(caller, { reason: 'x' }, blanks), /^only the lead/, JSON.stringify(caller))
    }
    assert.equal(isOrgLead('', blanks), false, 'no name is never an org lead')
    // The list as the parser gives it holds no blank; a configuration made some other way is not trusted to be so.
    const unparsed: Config = { ...base, techlead: 'TechLead', freeze: { leads: ['', '   '] } }
    for (const caller of ['', ' ', '   ']) assert.equal(isOrgLead(caller, unparsed), false, JSON.stringify(caller))
    assert.equal(freezeRoute('', blanks), 'terminal')
    assert.equal(readFreeze(p.freeze), null)
  })
})

describe('who may freeze: the whole table', () => {
  const callers = ['', ' ', 'TechLead', 'TechLead (2)', 'Boss', 'Boss (3)', 'boss', 'SWE1', 'Stranger', 'Bo']
  const lists: readonly unknown[] = [undefined, [], ['Boss'], ['', 'Boss'], [' Boss '], ['boss'], ['TechLead'], 'Boss']

  it('property: a caller may freeze exactly when it is a person at a terminal, the team\'s lead, or listed', () => {
    for (const leads of lists) {
      const on = withLeads(leads)
      const listed = Array.isArray(leads) ? leads.flatMap((one) => (typeof one === 'string' && one.trim() !== '' ? [one.trim()] : [])) : []
      for (const caller of callers) {
        const isTerminal = caller === ''
        const isLead = baseName(caller) === 'TechLead' && !isTerminal
        const isListed = caller.trim() !== '' && listed.includes(baseName(caller).trim())
        const expected = isTerminal ? 'terminal' : isLead ? 'lead' : isListed ? 'org-lead' : null
        assert.equal(freezeRoute(caller, on), expected, `${JSON.stringify(caller)} ${JSON.stringify(leads)}`)
      }
    }
  })
})

describe('the configuration', () => {
  it('reads freeze.leads from the file, and ignores a section that is not a list of names', () => {
    const read = (freeze: unknown): readonly string[] | undefined => (parseConfig({ ...base, freeze }) as Config | null)?.freeze?.leads
    assert.deepEqual(read({ leads: ['Boss', 'Boss', ' Chief '] }), ['Boss', 'Chief'])
    assert.equal(read({ leads: 'Boss' }), undefined)
    assert.equal(read(undefined), undefined)
    assert.notEqual(parseConfig({ ...base, freeze: 'oops' }), null, 'a section that cannot be read does not make the configuration unusable')
  })
})
