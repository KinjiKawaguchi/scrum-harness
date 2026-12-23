import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withOperations } from '../src/config-operations.ts'
import { parseConfig, parseSprint, type Config } from '../src/config.ts'
import type { OrgReading } from '../src/members/org-check.ts'
import { lintOrgLead } from '../src/members/org-lead.ts'
import { lintOrgOperations } from '../src/members/org-operations.ts'
import type { Definition } from '../src/talk/definition.ts'
import type { AppliedState } from '../src/settings/applied.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig, NOW } from './helpers.ts'

const file = parseConfig({ ...baseConfig, techlead: 'FileLead', members: ['SWE1'], alerts: { enabled: false, liaison: 'Liaison' }, launch: undefined }) as Config
const readers = { sprint: parseSprint }
const state = (lead: unknown): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], ...(lead === undefined ? {} : { lead }) } as never } })
const found = (lead: unknown): readonly string[] => lintOrgOperations(withOperations(file, state(lead), readers)).map((one) => `${one.rule} ${one.severity} ${one.subject}`)

describe('the head of the team\'s unit that the definition names and the harness cannot take as the lead', () => {
  it('is said where its label is none or cannot be a session\'s name, and the lead of the file stands', () => {
    for (const label of [null, 'Has Space', '../etc', 'A'.repeat(41), '']) {
      const lead = { id: 'lead-a', label }
      assert.deepEqual(found(lead), ['M-ORG-OPERATIONS-LEAD medium lead-a'], String(label))
      assert.equal(withOperations(file, state(lead), readers).techlead, 'FileLead', String(label))
    }
  })

  it('is said where its label is the liaison\'s, whatever the case, and where another agent has the label as well', () => {
    assert.deepEqual(found({ id: 'lead-a', label: 'Liaison' }), ['M-ORG-OPERATIONS-LEAD medium lead-a'])
    assert.deepEqual(found({ id: 'lead-a', label: 'liaison' }), ['M-ORG-OPERATIONS-LEAD medium lead-a'])
    assert.deepEqual(found({ id: 'lead-a', label: 'LeadA', isShared: true }), ['M-ORG-OPERATIONS-LEAD medium lead-a'])
  })

  it('names the reason in the message, and what to do', () => {
    const message = (lead: unknown): string => lintOrgOperations(withOperations(file, state(lead), readers))[0]?.message ?? ''
    assert.match(message({ id: 'lead-a', label: 'Has Space' }), /cannot be a session's name \(letters, digits, _ and -, up to 40/)
    assert.match(message({ id: 'lead-a', label: 'Liaison' }), /its label is the liaison's name/)
    assert.match(message({ id: 'lead-a', label: 'LeadA', isShared: true }), /another agent has the same label/)
    assert.match(message({ id: 'lead-a', label: 'Liaison' }), /the lead of the configuration file \(FileLead\) stands/)
    assert.match(message({ id: 'lead-a', label: 'Liaison' }), /\(version 7\)/)
    assert.match(lintOrgOperations(withOperations(file, state({ id: 'lead-a', label: 'Liaison' }), readers))[0]?.fix ?? '', /next definition version/)
  })

  it('is named by its label where it has no id', () => {
    assert.deepEqual(found({ label: 'Has Space' }), ['M-ORG-OPERATIONS-LEAD medium Has Space'])
    assert.deepEqual(found({}), ['M-ORG-OPERATIONS-LEAD medium head'])
  })

  it('is not said where the lead is taken, where the label is the file\'s lead, or where the definition names no head', () => {
    assert.deepEqual(found({ id: 'lead-a', label: 'LeadA' }), ['M-ORG-OPERATIONS-DIFF low techlead'])
    assert.deepEqual(found({ id: 'x', label: 'filelead' }), [])
    assert.deepEqual(found(undefined), [])
    assert.deepEqual(found('LeadA'), [])
  })
})

describe('the head of the unit where the node has not handed the team\'s settings over', () => {
  const unit = (id: string, head: string | null) => ({ id, parent: null, head, hasTeam: true, talkCustody: null, team: null, targets: [], aims: [], skippedAims: 0 })
  const agent = (id: string, label: string | null, at: string | null) => ({ id, label, unit: at, settings: { job: null, brief: null, runsOn: null } })
  const reading = (head: string | null, agents: readonly unknown[]): OrgReading => ({
    kind: 'read',
    unit: 'app',
    definition: { org: 'acme', version: 3, people: [], revoked: new Set(), units: [unit('app', head), unit('other', null)], agents, delegatedAgents: [], kpis: [], teamAims: {}, teamSkippedAims: {} } as unknown as Definition,
    confirmedAt: null,
    configChangedAt: null,
  })
  const said = (org: OrgReading, config: Config = file): string[] => lintOrgLead(config, org).map((one) => `${one.rule} ${one.severity} ${one.subject}`)
  const withMembers = (...members: string[]): Config => parseConfig({ ...baseConfig, techlead: 'FileLead', members, alerts: { enabled: false, liaison: 'Liaison' }, launch: undefined }) as Config

  it('is said where the head is listed as a member of the file: the file\'s lead stays in use', () => {
    const org = reading('lead-a', [agent('lead-a', 'LeadA', 'app')])
    assert.deepEqual(said(org, withMembers('SWE1', 'leada')), ['M-ORG-OPERATIONS-LEAD medium lead-a'])
    const message = lintOrgLead(withMembers('SWE1', 'LeadA'), org)[0]?.message ?? ''
    assert.match(message, /\(version 3\) names the agent lead-a as the head of the team's unit, and it is listed as a member in the configuration file\. The node has not handed the team's settings over, so the lead of the configuration file \(FileLead\) stands/)
  })

  it('is said where the head is an agent of another unit or of none', () => {
    assert.deepEqual(said(reading('lead-a', [agent('lead-a', 'LeadA', 'other')])), ['M-ORG-OPERATIONS-LEAD medium lead-a'])
    assert.deepEqual(said(reading('lead-a', [agent('lead-a', 'LeadA', null)])), ['M-ORG-OPERATIONS-LEAD medium lead-a'])
    assert.match(lintOrgLead(file, reading('lead-a', [agent('lead-a', 'LeadA', 'other')]))[0]?.message ?? '', /it is an agent of another unit, not of the unit of this team/)
  })

  it('is said where the head\'s label cannot be a lead\'s name, as it is where the settings are handed over', () => {
    assert.deepEqual(said(reading('lead-a', [agent('lead-a', 'Has Space', 'app')])), ['M-ORG-OPERATIONS-LEAD medium lead-a'])
    assert.deepEqual(said(reading('lead-a', [agent('lead-a', 'Liaison', 'app')])), ['M-ORG-OPERATIONS-LEAD medium lead-a'])
  })

  it('is not said for another agent of the unit that the file does not list (that is the unrun agent\'s finding), the file\'s own lead, a person, or no head', () => {
    assert.deepEqual(said(reading('lead-a', [agent('lead-a', 'LeadA', 'app')])), [])
    assert.deepEqual(said(reading('lead-a', [agent('lead-a', 'filelead', 'other')])), [])
    assert.deepEqual(said(reading('somebody', [agent('lead-a', 'LeadA', 'other')])), [])
    assert.deepEqual(said(reading(null, [agent('lead-a', 'LeadA', 'other')])), [])
  })

  it('is not said where the settings are handed over (the finding then comes with them), or where the definition is not read', () => {
    const org = reading('lead-a', [agent('lead-a', 'LeadA', 'other')])
    const handed = withOperations(withMembers('SWE1'), state({ id: 'x', label: 'Has Space' }), readers)
    assert.equal(handed.techlead, 'FileLead')
    assert.notEqual(handed.orgOperations, undefined)
    assert.deepEqual(said(org, handed), [])
    assert.deepEqual(said({ kind: 'unread', why: 'no definition is kept yet' }), [])
  })

  it('is among the findings of a refresh', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-org-lead-'))
    const context = { ...loadContext(paths(dir), file, NOW, fakePorts().sessions), org: reading('lead-a', [agent('lead-a', 'LeadA', 'other')]) }
    assert.ok(lintAll(context).active.some((one) => one.rule === 'M-ORG-OPERATIONS-LEAD'))
  })
})
