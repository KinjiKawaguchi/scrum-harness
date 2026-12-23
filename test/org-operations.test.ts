import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { configPath, loadConfig, parseConfig, parseSprint, SECTION_READERS, type Config } from '../src/config.ts'
import { followConfig } from '../src/config-follow.ts'
import { membersFromAgents } from '../src/config-members.ts'
import { withOperations } from '../src/config-operations.ts'
import { lintOrgOperations } from '../src/members/org-operations.ts'

import { DEFAULT_WAIT_HOURS, waitHoursOf } from '../src/team/staffing.ts'
import { readApplied, readAppliedState, type AppliedState } from '../src/settings/applied.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { NOW, talkConfig, world, type World } from './talk-fixture.ts'
import { parseStaffing } from '../src/team/staffing-config.ts'

type Obj = Record<string, unknown>

const SPRINT_FILE = { checkpoints: ['08:00', '13:00'], utcOffset: '+09:00', pointsField: 'Points', pointBudgets: { '1': 1, '3': 2 } }
const SPRINT_DEFINED = { checkpoints: ['09:00', '14:00', '21:00'], utcOffset: '+00:00', pointsField: 'Points', pointBudgets: { '1': 1, '2': 1, '3': 2, '5': 3 } }
const SETTINGS: Obj = { owner: 'owner', participants: [{ name: 'alice', kind: 'member', id: 'owner' }], talkCustody: ['hardware'] }

/** A definition that describes the team `app`: its owner, one participant, and the workingSettings it gives. */
const definitionBody = (w: World, version: number, workingSettings?: Obj): Obj => ({
  org: 'acme', label: 'Acme', version, prev: 'a'.repeat(64), root: { account: 'alice', publicKey: w.root.publicKey }, revoked: [], at: '2026-11-24T12:00:00Z',
  people: [{ id: 'owner', label: 'Alice', account: 'alice', devices: [] }],
  units: [{ id: 'app', label: 'App', team: { node: 'https://host.example', owner: 'owner', participants: { alice: 'owner' }, ...(workingSettings === undefined ? {} : { workingSettings }) } }],
  agents: [],
})

let later = 1
let p: Paths
let w: World
let config: Config

const deps = (): RuntimeDeps => ({ p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
const apply = (settings: Obj, body: Obj): { result?: { applied: number }; error?: { status: number; message: string } } =>
  JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'applySettings', settings, definition: w.signedDefinition(body) }), deps()).stdout)

beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-operations-')))
  w = world()
  config = talkConfig(baseConfig, w)
})

describe('applySettings with workingSettings', () => {
  it('keeps the definition\'s workingSettings, and answers the version', () => {
    const workingSettings = { sprint: SPRINT_DEFINED }
    assert.deepEqual(apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, workingSettings)), { result: { applied: 5 } })
    assert.deepEqual(readApplied(join(p.dir, 'talk'))?.settings.workingSettings, workingSettings)
  })

  it('refuses workingSettings that differ from the definition\'s, that it does not give, or that are left out, and keeps nothing', () => {
    const defined = { sprint: SPRINT_DEFINED }
    const refused: readonly (readonly [string, Obj, Obj])[] = [
      ['a value that differs', { ...SETTINGS, workingSettings: { sprint: { ...SPRINT_DEFINED, pointsField: 'Other' } } }, definitionBody(w, 5, defined)],
      ['a section the definition does not give', { ...SETTINGS, workingSettings: { sprint: SPRINT_DEFINED, dispatch: { enabled: true } } }, definitionBody(w, 5, defined)],
      ['workingSettings left out', SETTINGS, definitionBody(w, 5, defined)],
      ['workingSettings the definition does not have', { ...SETTINGS, workingSettings: defined }, definitionBody(w, 5)],
      ['a fraction', { ...SETTINGS, workingSettings: { sprint: { ...SPRINT_DEFINED, pointBudgets: { '1': 1.5 } } } }, definitionBody(w, 5, defined)],
    ]
    for (const [name, settings, body] of refused) {
      const reply = apply(settings, body)
      assert.equal(reply.error?.status, 400, name)
      assert.match(reply.error?.message ?? '', /\(workingSettings\)/, name)
      assert.equal(readApplied(join(p.dir, 'talk')), null, name)
    }
  })

  it('refuses workingSettings that are not an object', () => {
    for (const workingSettings of ['sprint', 7, ['sprint']]) {
      const reply = apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, { sprint: SPRINT_DEFINED }))
      assert.match(reply.error?.message ?? '', /\(malformed\)/)
    }
  })

  it('does not take the name the field had before the org settled it: a handed `operations` is a field it does not know', () => {
    const reply = apply({ ...SETTINGS, operations: { sprint: SPRINT_DEFINED } }, definitionBody(w, 5, { sprint: SPRINT_DEFINED }))
    assert.match(reply.error?.message ?? '', /\(malformed\)/)
    assert.equal(readApplied(join(p.dir, 'talk')), null)
  })

  it('keeps the same workingSettings whatever the order of their keys', () => {
    const reordered = { sprint: Object.fromEntries(Object.entries(SPRINT_DEFINED).toReversed()) }
    assert.deepEqual(apply({ ...SETTINGS, workingSettings: reordered }, definitionBody(w, 5, { sprint: SPRINT_DEFINED })), { result: { applied: 5 } })
  })
})

describe('withOperations', () => {
  const file = parseConfig({ ...baseConfig, sprint: SPRINT_FILE }) as Config
  const readers = { sprint: parseSprint }
  const applied = (workingSettings: Obj | undefined): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], ...(workingSettings === undefined ? {} : { workingSettings }) } } })

  it('takes the definition\'s section in place of the file\'s, and names a difference', () => {
    const taken = withOperations(file, applied({ sprint: SPRINT_DEFINED }), readers)
    assert.deepEqual(taken.sprint, SPRINT_DEFINED)
    assert.deepEqual(taken.orgOperations, { version: 7, taken: ['sprint'], unread: [], differs: ['sprint'] })
  })

  it('gives a team that has no sprint in its file the definition\'s, with no difference', () => {
    const bare = parseConfig({ ...baseConfig }) as Config
    const taken = withOperations(bare, applied({ sprint: SPRINT_DEFINED }), readers)
    assert.deepEqual(taken.sprint, SPRINT_DEFINED)
    assert.deepEqual(taken.orgOperations?.differs, [])
  })

  it('names no difference when the file has the same values', () => {
    const same = parseConfig({ ...baseConfig, sprint: SPRINT_DEFINED }) as Config
    assert.deepEqual(withOperations(same, applied({ sprint: Object.fromEntries(Object.entries(SPRINT_DEFINED).toReversed()) }), readers).orgOperations?.differs, [])
  })

  it('leaves the file\'s section in use for a section the definition gives in a shape the section does not have, or one it does not know, and names both', () => {
    const taken = withOperations(file, applied({ sprint: { checkpoints: [] }, dispatch: { enabled: true } }), readers)
    assert.deepEqual(taken.sprint, SPRINT_FILE)
    assert.deepEqual(taken.orgOperations, { version: 7, taken: [], unread: ['sprint', 'dispatch'], differs: [] })
  })

  it('takes a section by its own name: a section of another name that has the sprint\'s shape is not the sprint', () => {
    const taken = withOperations(file, applied({ dispatch: SPRINT_DEFINED }), readers)
    assert.deepEqual(taken.sprint, SPRINT_FILE)
    assert.deepEqual(taken.orgOperations, { version: 7, taken: [], unread: ['dispatch'], differs: [] })
  })

  it('says the settings cannot be read, and takes nothing, when they are in the folder but not readable', () => {
    const taken = withOperations(file, { kind: 'unreadable' }, readers)
    assert.deepEqual(taken.sprint, SPRINT_FILE)
    assert.deepEqual(taken.orgOperations, { version: null, isUnreadable: true, taken: [], unread: [], differs: [] })
  })

  it('is the same configuration when the definition gives no workingSettings, or nothing was applied', () => {
    for (const given of [{ kind: 'absent' } as const, applied(undefined), applied({})]) assert.equal(withOperations(file, given, readers), file)
  })
})

describe('loadConfig with the settings the definition gave', () => {
  const writeFile = (value: Obj): void => writeFileSync(configPath(p.dir), JSON.stringify(value))

  it('runs with the definition\'s sprint once the settings are applied, and with the file\'s before', () => {
    writeFile({ ...baseConfig, sprint: SPRINT_FILE })
    assert.deepEqual(loadConfig(p.dir)?.sprint, SPRINT_FILE)
    assert.equal(loadConfig(p.dir)?.orgOperations, undefined)
    const workingSettings = { sprint: SPRINT_DEFINED }
    assert.equal(apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, workingSettings)).result?.applied, 5)
    assert.deepEqual(loadConfig(p.dir)?.sprint, SPRINT_DEFINED)
  })

  it('does not start story points for a team whose file has no sprint section: the names of the fields are the file\'s', () => {
    writeFile({ ...baseConfig })
    assert.equal(loadConfig(p.dir)?.sprint, undefined)
    const workingSettings = { sprint: SPRINT_DEFINED }
    apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, workingSettings))
    assert.equal(loadConfig(p.dir)?.sprint, undefined)
    assert.deepEqual(loadConfig(p.dir)?.orgOperations?.unread, ['sprint'])
  })

  it('tells a file that is not there from one that is there and cannot be read', () => {
    const dir = join(p.dir, 'talk')
    mkdirSync(dir, { recursive: true })
    assert.deepEqual(readAppliedState(dir), { kind: 'absent' })
    for (const text of ['', '{', 'null', '[]', '{"version":"5","settings":{}}', '{"version":5,"settings":null}']) {
      writeFileSync(join(dir, 'applied-settings.json'), text)
      assert.deepEqual(readAppliedState(dir), { kind: 'unreadable' }, text)
      assert.equal(readApplied(dir), null, text)
    }
    rmSync(join(dir, 'applied-settings.json'))
    mkdirSync(join(dir, 'applied-settings.json'))
    assert.deepEqual(readAppliedState(dir), { kind: 'unreadable' }, 'a folder in its place')
    rmSync(join(dir, 'applied-settings.json'), { recursive: true })
    writeFileSync(join(dir, 'applied-settings.json'), '{"version":5,"settings":{}}')
    assert.equal(readAppliedState(dir).kind, 'read')
  })

  it('runs with the file\'s sections, and says so, when the settings are there but cannot be read', () => {
    writeFile({ ...baseConfig, sprint: SPRINT_FILE })
    mkdirSync(join(p.dir, 'talk'), { recursive: true })
    writeFileSync(join(p.dir, 'talk', 'applied-settings.json'), '{')
    const loaded = loadConfig(p.dir)
    assert.deepEqual(loaded?.sprint, SPRINT_FILE)
    assert.equal(loaded?.orgOperations?.isUnreadable, true)
  })

  it('keeps what a process had taken while the settings cannot be read, and takes the new ones when they can be again', () => {
    writeFile({ ...baseConfig, sprint: SPRINT_FILE })
    const workingSettings = { sprint: SPRINT_DEFINED }
    apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, workingSettings))
    const current = followConfig(p.dir, loadConfig(p.dir) as Config)
    assert.deepEqual(current().sprint, SPRINT_DEFINED)
    const applied = join(p.dir, 'talk', 'applied-settings.json')
    const bump = (): void => {
      const at = new Date(Date.now() + (later += 5000))
      utimesSync(applied, at, at)
    }
    writeFileSync(applied, '{')
    bump()
    assert.deepEqual(current().sprint, SPRINT_DEFINED)
    assert.equal(current().orgOperations?.isUnreadable, true)
    const next = { sprint: { ...SPRINT_DEFINED, utcOffset: '+02:00' } }
    apply({ ...SETTINGS, workingSettings: next }, definitionBody(w, 6, next))
    bump()
    assert.equal(current().sprint?.utcOffset, '+02:00')
    assert.equal(current().orgOperations?.isUnreadable, undefined)
  })

  it('is followed by a process that lives long: a new version of the settings is taken without the file changing', () => {
    writeFile({ ...baseConfig, sprint: SPRINT_FILE })
    mkdirSync(join(p.dir, 'talk'), { recursive: true })
    const started = loadConfig(p.dir) as Config
    const current = followConfig(p.dir, started)
    assert.deepEqual(current().sprint, SPRINT_FILE)
    const workingSettings = { sprint: SPRINT_DEFINED }
    apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, workingSettings))
    const later = new Date(Date.now() + 60_000)
    utimesSync(join(p.dir, 'talk', 'applied-settings.json'), later, later)
    assert.deepEqual(current().sprint, SPRINT_DEFINED)
  })
})

describe('the findings of workingSettings', () => {
  const file = parseConfig({ ...baseConfig, sprint: SPRINT_FILE }) as Config
  const found = (config: Config): readonly string[] => lintOrgOperations(config).map((one) => `${one.rule} ${one.severity} ${one.subject}`)

  it('says nothing while the definition gives no workingSettings', () => {
    assert.deepEqual(found(file), [])
  })

  it('names settings that are there and cannot be read (medium), and nothing else of workingSettings', () => {
    assert.deepEqual(found(withOperations(file, { kind: 'unreadable' }, { sprint: parseSprint })), ['M-ORG-OPERATIONS-FILE medium applied-settings.json'])
  })

  it('names a section the harness cannot take (medium) and a section that differs from the file\'s (low)', () => {
    const taken = withOperations(file, { kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], workingSettings: { sprint: SPRINT_DEFINED, dispatch: {} } } } }, { sprint: parseSprint })
    assert.deepEqual(found(taken), ['M-ORG-OPERATIONS-UNREAD medium dispatch', 'M-ORG-OPERATIONS-DIFF low sprint'])
  })

  it('reach the lead through lint, from the configuration loaded after the settings were applied', () => {
    writeFileSync(configPath(p.dir), JSON.stringify({ ...baseConfig, sprint: SPRINT_FILE, runtime: { talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app' } } }))
    const workingSettings = { sprint: SPRINT_DEFINED, scripts: {} }
    assert.equal(apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, workingSettings)).result?.applied, 5)
    const loaded = loadConfig(p.dir) as Config
    const result = lintAll(loadContext(p, loaded, NOW, fakePorts().sessions, null))
    assert.deepEqual(result.active.filter((one) => one.rule.startsWith('M-ORG-OPERATIONS')).map((one) => `${one.rule} ${one.subject}`), ['M-ORG-OPERATIONS-UNREAD scripts', 'M-ORG-OPERATIONS-DIFF sprint'])
  })
})

describe('the members the definition names', () => {
  const agent = (id: string, label: string | null, participant = id) => ({ participant, id, label })
  const file = parseConfig({ ...baseConfig, techlead: 'Lead', members: ['SWE1', 'SWE2'], alerts: { enabled: false, liaison: 'Liaison' }, launch: undefined }) as Config
  const state = (agents: readonly ReturnType<typeof agent>[]): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], agents } } })
  const readers = { sprint: parseSprint }

  it('takes the agents under their labels, other than the roles the configuration names', () => {
    const agents = [agent('lead', 'Lead'), agent('liaison', 'Liaison'), agent('swe1', 'SWE1'), agent('swe3', 'SWE3'), agent('ticket-worker', 'TicketWorker')]
    const taken = withOperations({ ...file, launch: { ticket: { agent: 'TicketWorker' } } } as unknown as Config, state(agents), readers)
    assert.deepEqual(taken.members, ['SWE1', 'SWE3'])
    assert.deepEqual(taken.orgOperations?.taken, ['members'])
    assert.deepEqual(taken.orgOperations?.differs, ['members'])
  })

  it('names no difference when the file has the same members, in any case and order', () => {
    const taken = withOperations(file, state([agent('swe2', 'swe2'), agent('swe1', 'Swe1')]), readers)
    assert.deepEqual(taken.members, ['swe2', 'Swe1'])
    assert.deepEqual(taken.orgOperations?.differs, [])
  })

  it('leaves out an agent whose label cannot be a member\'s name, or that another agent has too, and says which', () => {
    const agents = [agent('a', 'Has Space'), agent('b', '../etc'), agent('c', null), agent('d', 'x'.repeat(41)), agent('e', 'Same'), agent('f', 'SAME'), agent('g', 'Good_one-2')]
    const taken = withOperations(file, state(agents), readers)
    assert.deepEqual(taken.members, ['Good_one-2'])
    assert.deepEqual(taken.orgOperations?.skippedAgents, [{ id: 'a', why: 'name' }, { id: 'b', why: 'name' }, { id: 'c', why: 'name' }, { id: 'd', why: 'name' }, { id: 'e', why: 'duplicate' }, { id: 'f', why: 'duplicate' }])
  })

  it('keeps the file\'s members when the definition names no agent that can be one, or no agent', () => {
    for (const agents of [[], [agent('lead', 'Lead')], [agent('a', 'Has Space')]]) {
      const taken = withOperations(file, state(agents), readers)
      assert.deepEqual(taken.members, ['SWE1', 'SWE2'])
      assert.equal(taken.orgOperations?.taken.includes('members') ?? false, false)
    }
  })

  it('splits labels the way the pure function does, without regard to the case of a role', () => {
    assert.deepEqual(membersFromAgents([agent('lead', 'LEAD'), agent('a', 'A')], ['lead', undefined]), { names: ['A'], skipped: [] })
    assert.deepEqual(membersFromAgents([agent('x', 'X', 'liaison-participant')], ['Liaison-Participant']), { names: [], skipped: [] })
  })

  it('reaches the lead through lint, for a skipped agent', () => {
    const taken = withOperations(file, state([agent('a', 'Has Space'), agent('e', 'Same'), agent('f', 'same')]), readers)
    assert.deepEqual(lintOrgOperations(taken).map((one) => `${one.rule} ${one.severity} ${one.subject}`), ['M-ORG-OPERATIONS-MEMBER medium a', 'M-ORG-OPERATIONS-MEMBER medium e', 'M-ORG-OPERATIONS-MEMBER medium f'])
    const [bad, duplicate] = lintOrgOperations(taken)
    assert.match(bad?.message ?? '', /cannot be a member's name/)
    assert.match(duplicate?.message ?? '', /another agent of the team has too/)
  })

  it('runs through loadConfig once the settings are applied: the members are the definition\'s', () => {
    writeFileSync(configPath(p.dir), JSON.stringify({ ...baseConfig, members: ['SWE1'] }))
    const body = definitionBody(w, 5)
    const unit = (body.units as Obj[])[0] as { team: Obj }
    unit.team.participants = { alice: 'owner', swe9: 'swe9' }
    ;(body as { agents: Obj[] }).agents = [{ id: 'swe9', label: 'SWE9', unit: 'app' }]
    const settings = { ...SETTINGS, participants: [{ name: 'alice', kind: 'member', id: 'owner' }, { name: 'swe9', kind: 'agent', id: 'swe9' }] }
    assert.equal(apply(settings, body).result?.applied, 5)
    assert.deepEqual(loadConfig(p.dir)?.members, ['SWE9'])
  })
})

describe('the staffing section', () => {
  const file = parseConfig({ ...baseConfig, staffing: { waitHours: 6 } }) as Config
  const readers = SECTION_READERS
  const applied = (workingSettings: Obj): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], workingSettings } } })

  it('is taken from the definition in place of the file\'s, and names a difference', () => {
    const taken = withOperations(file, applied({ staffing: { waitHours: 12 } }), readers)
    assert.equal(waitHoursOf(taken), 12)
    assert.deepEqual(taken.orgOperations, { version: 7, taken: ['staffing'], unread: [], differs: ['staffing'] })
  })

  it('may be empty, which is the default wait, and may be 0, which is off', () => {
    assert.equal(waitHoursOf(withOperations(file, applied({ staffing: {} }), readers)), DEFAULT_WAIT_HOURS)
    assert.equal(waitHoursOf(withOperations(file, applied({ staffing: { waitHours: 0 } }), readers)), 0)
  })

  it('leaves the file\'s section in use for a shape it does not have, and says so', () => {
    for (const staffing of [{ waitHours: -1 }, { waitHours: '6' }, { waitHours: 1.5e400 }, [], 'six', null]) {
      const taken = withOperations(file, applied({ staffing }), readers)
      assert.equal(waitHoursOf(taken), 6, JSON.stringify(staffing))
      assert.deepEqual(taken.orgOperations?.unread, ['staffing'], JSON.stringify(staffing))
    }
  })

  it('takes no section by a name that only objects have (toString, constructor)', () => {
    const taken = withOperations(file, applied({ toString: {}, constructor: {}, hasOwnProperty: {} }), readers)
    assert.deepEqual(taken.orgOperations, { version: 7, taken: [], unread: ['toString', 'constructor', 'hasOwnProperty'], differs: [] })
    assert.equal(waitHoursOf(taken), 6)
  })

  it('reaches every process through loadConfig, with the sprint of the same settings', () => {
    writeFileSync(configPath(p.dir), JSON.stringify({ ...baseConfig, sprint: SPRINT_FILE }))
    const workingSettings = { sprint: SPRINT_DEFINED, staffing: { waitHours: 3 } }
    assert.equal(apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, workingSettings)).result?.applied, 5)
    const loaded = loadConfig(p.dir) as Config
    assert.equal(waitHoursOf(loaded), 3)
    assert.deepEqual(loaded.sprint, SPRINT_DEFINED)
  })
})

describe('the readerGate section', () => {
  const GATE = { repos: ['example-org/app'], readers: ['Reviewer'], check: 'ci-result', minutes: 20, everyMinutes: 5, stuckMinutes: 45 }
  const file = parseConfig({ ...baseConfig, readerGate: { repos: ['example-org/other'], readers: ['Someone'] } }) as Config
  const readers = SECTION_READERS
  const applied = (workingSettings: Obj): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], workingSettings } } })

  it('is taken from the definition in place of the file\'s, with the defaults the file\'s own text gets, and names a difference', () => {
    const taken = withOperations(file, applied({ readerGate: GATE }), readers)
    assert.deepEqual(taken.readerGate, GATE)
    assert.deepEqual(taken.orgOperations?.differs, ['readerGate'])
    const short = withOperations(file, applied({ readerGate: { repos: ['example-org/app'], readers: ['Reviewer'] } }), readers)
    assert.deepEqual(short.readerGate, { repos: ['example-org/app'], readers: ['Reviewer'], check: 'pr-result', minutes: 30, everyMinutes: 10, stuckMinutes: 90 })
  })

  it('gives a team whose file has no readerGate the definition\'s, with no difference', () => {
    const bare = parseConfig({ ...baseConfig }) as Config
    const taken = withOperations(bare, applied({ readerGate: GATE }), readers)
    assert.deepEqual(taken.readerGate, GATE)
    assert.deepEqual(taken.orgOperations?.differs, [])
  })

  it('leaves the file\'s section in use, and says so, for a shape it does not have', () => {
    const wrong: readonly unknown[] = [{}, { repos: [], readers: ['R'] }, { repos: ['example-org/app'], readers: [] }, { repos: ['no-owner'], readers: ['R'] }, { ...GATE, extra: 1 }, { ...GATE, minutes: 0 }, { ...GATE, check: '' }, 'gate', null, []]
    for (const readerGate of wrong) {
      const taken = withOperations(file, applied({ readerGate }), readers)
      assert.deepEqual(taken.readerGate, file.readerGate, JSON.stringify(readerGate))
      assert.deepEqual(taken.orgOperations?.unread, ['readerGate'], JSON.stringify(readerGate))
    }
  })

  it('reaches every process through loadConfig', () => {
    writeFileSync(configPath(p.dir), JSON.stringify({ ...baseConfig }))
    const workingSettings = { readerGate: GATE }
    assert.equal(apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, workingSettings)).result?.applied, 5)
    assert.deepEqual(loadConfig(p.dir)?.readerGate, GATE)
  })
})

describe('the alerts section', () => {
  const ALERTS = { enabled: true, liaison: 'Liaison', epicStallMinutes: 90, parkedLabels: ['epic:parked', 'epic:later'], mainWatch: { repos: ['example-org/app'], requiredChecks: ['pr-result'], leadMinutes: 10, ownerMinutes: 60 } }
  const file = parseConfig({ ...baseConfig, alerts: { enabled: true, isDesktopEnabled: false, epicStallMinutes: 30 } }) as Config
  const applied = (workingSettings: Obj): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], workingSettings } } })

  it('is taken from the definition in place of the file\'s, with the defaults the file\'s own text gets, and names a difference', () => {
    const taken = withOperations(file, applied({ alerts: ALERTS }), SECTION_READERS)
    assert.equal(taken.alerts?.epicStallMinutes, 90)
    assert.equal(taken.alerts?.liaison, 'Liaison')
    assert.equal(taken.alerts?.emptyEscalateMinutes, 30)
    assert.deepEqual(taken.alerts?.mainWatch?.repos, ['example-org/app'])
    assert.deepEqual(taken.orgOperations?.differs, ['alerts'])
  })

  it('watches only repositories of the team: one outside the file\'s repos refuses the section, whatever the case of the name', () => {
    const inside = withOperations(file, applied({ alerts: { enabled: true, mainWatch: { repos: ['EXAMPLE-ORG/App', 'example-org/app-mobile'] } } }), SECTION_READERS)
    assert.deepEqual(inside.alerts?.mainWatch?.repos, ['EXAMPLE-ORG/App', 'example-org/app-mobile'])
    for (const repos of [['example-org/app', 'example-org/elsewhere'], ['other-org/app'], ['example-org/app-mobile2']]) {
      const taken = withOperations(file, applied({ alerts: { enabled: true, mainWatch: { repos } } }), SECTION_READERS)
      assert.deepEqual(taken.alerts, file.alerts, JSON.stringify(repos))
      assert.deepEqual(taken.orgOperations?.unread, ['alerts'], JSON.stringify(repos))
    }
    assert.deepEqual(withOperations(file, applied({ alerts: { enabled: true } }), SECTION_READERS).orgOperations?.taken, ['alerts'])
    const mixed = parseConfig({ ...baseConfig, repos: ['Example-Org/App'] }) as Config
    assert.deepEqual(withOperations(mixed, applied({ alerts: { enabled: true, mainWatch: { repos: ['example-org/app'] } } }), SECTION_READERS).orgOperations?.taken, ['alerts'])
  })

  it('leaves the desktop notification to the machine: the file\'s value stays, and the default is used when the file has none', () => {
    assert.equal(withOperations(file, applied({ alerts: ALERTS }), SECTION_READERS).alerts?.isDesktopEnabled, false)
    const bare = parseConfig({ ...baseConfig }) as Config
    assert.equal(withOperations(bare, applied({ alerts: ALERTS }), SECTION_READERS).alerts?.isDesktopEnabled, true)
  })

  it('refuses a section that gives the setting of the machine, or a shape it does not have, and keeps the file\'s', () => {
    const wrong: readonly unknown[] = [{ ...ALERTS, isDesktopEnabled: true }, { ...ALERTS, isDesktopEnabled: false }, {}, { enabled: 'yes' }, { enabled: true, epicStallMinutes: 0 }, { enabled: true, mainWatch: { repos: [] } }, 'alerts', null, []]
    for (const alerts of wrong) {
      const taken = withOperations(file, applied({ alerts }), SECTION_READERS)
      assert.deepEqual(taken.alerts, file.alerts, JSON.stringify(alerts))
      assert.deepEqual(taken.orgOperations?.unread, ['alerts'], JSON.stringify(alerts))
    }
  })

  it('reaches every process through loadConfig, with the machine\'s own setting kept', () => {
    writeFileSync(configPath(p.dir), JSON.stringify({ ...baseConfig, alerts: { enabled: false, isDesktopEnabled: false } }))
    const workingSettings = { alerts: ALERTS }
    assert.equal(apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, workingSettings)).result?.applied, 5)
    const loaded = loadConfig(p.dir) as Config
    assert.equal(loaded.alerts?.enabled, true)
    assert.equal(loaded.alerts?.isDesktopEnabled, false)
    assert.equal(loaded.alerts?.liaison, 'Liaison')
  })
})

describe('the otherTeams and upperLead sections', () => {
  const file = parseConfig({ ...baseConfig, otherTeams: { enabled: true, tell: false }, upperLead: { team: 'old', name: 'OldLead' } }) as Config
  const applied = (workingSettings: Obj): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], workingSettings } } })

  it('takes tell from the definition and keeps the machine\'s own reading of the other teams\' folders', () => {
    const taken = withOperations(file, applied({ otherTeams: { tell: true } }), SECTION_READERS)
    assert.deepEqual(taken.otherTeams, { enabled: true, tell: true })
    assert.deepEqual(withOperations(parseConfig({ ...baseConfig }) as Config, applied({ otherTeams: { tell: true } }), SECTION_READERS).otherTeams, { enabled: false, tell: true })
    assert.deepEqual(taken.orgOperations?.differs, ['otherTeams'])
  })

  it('refuses an otherTeams section that gives enabled, or has a shape it does not have, and keeps the file\'s', () => {
    for (const otherTeams of [{ enabled: true, tell: true }, { enabled: false }, { tell: 'yes' }, { tell: true, other: 1 }, 'tell', null, []]) {
      const taken = withOperations(file, applied({ otherTeams }), SECTION_READERS)
      assert.deepEqual(taken.otherTeams, file.otherTeams, JSON.stringify(otherTeams))
      assert.deepEqual(taken.orgOperations?.unread, ['otherTeams'], JSON.stringify(otherTeams))
    }
  })

  const UPPER = { unit: 'platform', agents: [{ id: 'platform-lead', label: 'PlatformLead' }, { id: 'unlabeled', label: null }] }
  const appliedUnder = (workingSettings: Obj, upper?: unknown): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], workingSettings, ...(upper === undefined ? {} : { upper }) } as never } })

  it('takes upperLead from the definition when it names an agent of the unit above the team\'s, by label or by id', () => {
    for (const name of ['PlatformLead', 'platform-lead', 'unlabeled']) {
      const taken = withOperations(file, appliedUnder({ upperLead: { team: 'platform', name } }, UPPER), SECTION_READERS)
      assert.deepEqual(taken.upperLead, { team: 'platform', name }, name)
      assert.deepEqual(taken.orgOperations?.differs, ['upperLead'], name)
    }
  })

  it('refuses an upperLead that is not of the unit above: another unit, an agent that is not in it, no unit above, or a shape it does not have', () => {
    const wrong: readonly [unknown, unknown][] = [
      [{ team: 'other', name: 'PlatformLead' }, UPPER], [{ team: 'platform', name: 'Stranger' }, UPPER], [{ team: 'platform', name: 'null' }, UPPER], [{ team: 'platform', name: 'PlatformLead' }, undefined],
      [{ team: 'platform', name: 'PlatformLead' }, { unit: 'platform', agents: [] }], [{ team: 'platform', name: 'PlatformLead' }, { unit: 'platform', agents: 'PlatformLead' }],
      [{ team: 'platform', name: 'PlatformLead' }, { agents: UPPER.agents }], [{ team: 'platform', name: 'PlatformLead' }, 'platform'],
      [{ team: 'platform', name: 'PlatformLead' }, { unit: 'platform', agents: [null] }], [{ team: 'platform', name: 'PlatformLead' }, { unit: 'platform', agents: [{ id: 5, label: 'PlatformLead' }] }],
      [{ team: 'platform' }, UPPER], [{ team: 'platform', name: 'a b' }, UPPER], [{ team: 'platform', name: 'PlatformLead', extra: 1 }, UPPER], ['PlatformLead', UPPER], [null, UPPER], [[], UPPER],
    ]
    for (const [upperLead, upper] of wrong) {
      const taken = withOperations(file, appliedUnder({ upperLead }, upper), SECTION_READERS)
      assert.deepEqual(taken.upperLead, file.upperLead, JSON.stringify([upperLead, upper]))
      assert.deepEqual(taken.orgOperations?.unread, ['upperLead'], JSON.stringify([upperLead, upper]))
    }
  })

  it('keeps the unit above the team\'s and its agents from the definition, and none for a unit at the top', () => {
    const above = { ...definitionBody(w, 5), units: [{ id: 'platform', label: 'Platform' }, { id: 'app', label: 'App', parent: 'platform', team: { node: 'https://host.example', owner: 'owner', participants: { alice: 'owner' } } }], agents: [{ id: 'platform-lead', label: 'PlatformLead', unit: 'platform' }, { id: 'someone', label: 'Someone', unit: 'elsewhere' }] }
    assert.equal(apply(SETTINGS, above).result?.applied, 5)
    assert.deepEqual(readApplied(join(p.dir, 'talk'))?.settings.upper, { unit: 'platform', agents: [{ id: 'platform-lead', label: 'PlatformLead' }] })
    assert.equal(apply(SETTINGS, definitionBody(w, 6)).result?.applied, 6)
    assert.equal(readApplied(join(p.dir, 'talk'))?.settings.upper, undefined)
  })

  it('reaches every process through loadConfig', () => {
    writeFileSync(configPath(p.dir), JSON.stringify({ ...baseConfig, otherTeams: { enabled: true } }))
    const workingSettings = { otherTeams: { tell: true }, upperLead: { team: 'platform', name: 'PlatformLead' } }
    const above = { ...definitionBody(w, 5, workingSettings), units: [{ id: 'platform', label: 'Platform' }, { id: 'app', label: 'App', parent: 'platform', team: { node: 'https://host.example', owner: 'owner', participants: { alice: 'owner' }, workingSettings } }], agents: [{ id: 'platform-lead', label: 'PlatformLead', unit: 'platform' }] }
    assert.equal(apply({ ...SETTINGS, workingSettings }, above).result?.applied, 5)
    const loaded = loadConfig(p.dir) as Config
    assert.deepEqual(loaded.otherTeams, { enabled: true, tell: true })
    assert.deepEqual(loaded.upperLead, { team: 'platform', name: 'PlatformLead' })
  })
})

describe('the dispatch section', () => {
  const DISPATCH = { enabled: true, baseBranch: 'develop', skipLabels: ['hold'], orderField: 'Order', utcOffset: '+02:00', members: ['SWE1'], linkedBranchPrefix: 'work', unprioritized: 'skip' }
  const file = parseConfig({ ...baseConfig, dispatch: { enabled: false, scriptDir: '/opt/example/scripts' } }) as Config
  const applied = (workingSettings: Obj): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], workingSettings } } })

  it('is taken from the definition in place of the file\'s, with the defaults the file\'s own text gets, and names a difference', () => {
    const taken = withOperations(file, applied({ dispatch: DISPATCH }), SECTION_READERS)
    assert.deepEqual({ ...taken.dispatch, scriptDir: undefined }, { ...DISPATCH, notes: [], scriptDir: undefined })
    assert.deepEqual(taken.orgOperations?.differs, ['dispatch'])
    assert.deepEqual(withOperations(file, applied({ dispatch: { enabled: true } }), SECTION_READERS).dispatch, { enabled: true, baseBranch: 'main', skipLabels: [], utcOffset: '+09:00', notes: [], scriptDir: '/opt/example/scripts' })
  })

  it('keeps the folder of programs the file names, and has none when the file has none', () => {
    assert.equal(withOperations(file, applied({ dispatch: DISPATCH }), SECTION_READERS).dispatch?.scriptDir, '/opt/example/scripts')
    const bare = parseConfig({ ...baseConfig }) as Config
    assert.equal('scriptDir' in (withOperations(bare, applied({ dispatch: DISPATCH }), SECTION_READERS).dispatch ?? {}), false)
  })

  it('refuses a section that names a folder of programs, or has a shape it does not have, and keeps the file\'s', () => {
    const wrong: readonly unknown[] = [{ ...DISPATCH, scriptDir: '/x' }, { ...DISPATCH, scriptDir: '' }, {}, { enabled: 'yes' }, { enabled: true, unprioritized: 'first' }, { enabled: true, utcOffset: 'late' }, 'dispatch', null, []]
    for (const dispatch of wrong) {
      const taken = withOperations(file, applied({ dispatch }), SECTION_READERS)
      assert.deepEqual(taken.dispatch, file.dispatch, JSON.stringify(dispatch))
      assert.deepEqual(taken.orgOperations?.unread, ['dispatch'], JSON.stringify(dispatch))
    }
  })

  it('says a plain branch name only, and never gives up what stops work from being handed over', () => {
    const bad = ['-x', '.x', 'a b', 'a\nb', 'a..b', 'a//b', 'a/.b', 'a/', 'a.', 'x.lock', '', 'a;b', 'a$b', 'a'.repeat(101)]
    for (const name of bad) {
      for (const dispatch of [{ ...DISPATCH, baseBranch: name }, { ...DISPATCH, linkedBranchPrefix: name }]) {
        const taken = withOperations(file, applied({ dispatch }), SECTION_READERS)
        assert.deepEqual(taken.orgOperations?.unread, ['dispatch'], JSON.stringify(name))
      }
    }
    for (const name of ['main', 'release/1.2', 'feat_x-1', 'a'.repeat(100)]) assert.deepEqual(withOperations(file, applied({ dispatch: { ...DISPATCH, baseBranch: name, linkedBranchPrefix: name } }), SECTION_READERS).orgOperations?.taken, ['dispatch'], name)
    const strict = parseConfig({ ...baseConfig, dispatch: { enabled: true, skipLabels: ['hold', 'wontfix'], unprioritized: 'skip' } }) as Config
    for (const dispatch of [{ enabled: true }, { enabled: true, skipLabels: ['hold'] }, { enabled: true, skipLabels: ['wontfix', 'hold'], unprioritized: 'last' }, { enabled: true, skipLabels: ['wontfix', 'hold'] }, { enabled: true, skipLabels: ['Hold', 'wontfix'], unprioritized: 'skip' }]) {
      assert.deepEqual(withOperations(strict, applied({ dispatch }), SECTION_READERS).orgOperations?.unread, ['dispatch'], JSON.stringify(dispatch))
    }
    const wider = withOperations(strict, applied({ dispatch: { enabled: true, skipLabels: ['wontfix', 'hold', 'later'], unprioritized: 'skip' } }), SECTION_READERS)
    assert.deepEqual(wider.dispatch?.skipLabels, ['wontfix', 'hold', 'later'])
    assert.deepEqual(withOperations(file, applied({ dispatch: { enabled: true, unprioritized: 'last', skipLabels: [] } }), SECTION_READERS).orgOperations?.taken, ['dispatch'])
  })

  it('hands only to members of the team: a name outside it refuses the section, and the team is the definition\'s when it names one', () => {
    const outside = withOperations(file, applied({ dispatch: { ...DISPATCH, members: ['SWE1', 'Stranger'] } }), SECTION_READERS)
    assert.deepEqual(outside.dispatch, file.dispatch)
    assert.deepEqual(outside.orgOperations?.unread, ['dispatch'])
    const agent = (label: string) => ({ participant: label.toLowerCase(), id: label.toLowerCase(), label })
    const withAgents = (members: readonly string[]): AppliedState => ({ kind: 'read', record: { version: 7, settings: { owner: 'owner', participants: [], talkCustody: [], agents: members.map(agent), workingSettings: { dispatch: { ...DISPATCH, members: ['Newcomer'] } } } } })
    assert.deepEqual(withOperations(file, withAgents(['Newcomer']), SECTION_READERS).dispatch?.members, ['Newcomer'])
    assert.deepEqual(withOperations(file, withAgents(['Other']), SECTION_READERS).orgOperations?.unread, ['dispatch'])
    assert.deepEqual(withOperations(file, applied({ dispatch: { enabled: true, members: [] } }), SECTION_READERS).dispatch?.members, [])
  })

  it('reaches every process through loadConfig', () => {
    writeFileSync(configPath(p.dir), JSON.stringify({ ...baseConfig, dispatch: { enabled: false, scriptDir: '/opt/example/scripts' } }))
    const workingSettings = { dispatch: DISPATCH }
    assert.equal(apply({ ...SETTINGS, workingSettings }, definitionBody(w, 5, workingSettings)).result?.applied, 5)
    const loaded = loadConfig(p.dir) as Config
    assert.equal(loaded.dispatch?.enabled, true)
    assert.deepEqual(loaded.dispatch?.members, ['SWE1'])
    assert.equal(loaded.dispatch?.scriptDir, '/opt/example/scripts')
  })
})
