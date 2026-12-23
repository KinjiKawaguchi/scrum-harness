import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseConfig, SECTION_READERS, type Config } from '../src/config.ts'
import { withOperations } from '../src/config-operations.ts'
import { config as base } from './helpers.ts'

const file = parseConfig({ ...base, techlead: 'FileLead', members: ['SWE1'], launch: undefined }) as Config

// The settings were applied at version 7; the newest kept definition gives the head the label that an agent had at 7.
const at = (agents: unknown, lead: unknown): Config =>
  withOperations(file, { kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], agents } as never } } as never, SECTION_READERS, { holders: [], agents: [], lead } as never)

describe('a name that moved to the lead in a newer definition', () => {
  it('is the lead and not a member as well', () => {
    const now = at([{ participant: 'swe', id: 'swe', label: 'Alpha' }, { participant: 'dev', id: 'dev', label: 'Beta' }], { id: 'lead-a', label: 'Alpha' })
    assert.equal(now.techlead, 'Alpha')
    assert.ok(!now.members.includes('Alpha'))
  })
})

describe('the agent that is the lead', () => {
  it('is left out of the members by its id, whatever label the settings kept with it', () => {
    const now = at([{ participant: 'old', id: 'lead-a', label: 'Old' }, { participant: 'dev', id: 'dev', label: 'Beta' }], { id: 'lead-a', label: 'LeadA' })
    assert.equal(now.techlead, 'LeadA')
    assert.deepEqual(now.members, ['Beta'])
  })
})

describe('where no kept definition verifies', () => {
  it('the lead kept with the applied settings stands', () => {
    const state = { kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], lead: { id: 'lead-a', label: 'LeadA' } } as never } } as const
    assert.equal(withOperations(file, state, SECTION_READERS, { holders: [], agents: [], lead: null, isUnverified: true }).techlead, 'LeadA')
  })
})
