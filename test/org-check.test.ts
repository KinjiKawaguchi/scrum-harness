import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { memberCommand, type WatchdogDeps } from '../src/members/command.ts'
import { lintOrg, lintUnitSplit, readOrg, whyNotInOrg } from '../src/members/org-check.ts'
import type { LaunchPlan } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'
import { ed25519Signer, talkConfig, world, type World } from './talk-fixture.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-org-work-'))
const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir }, Bob: { dir } } }
const parsed = parseConfig({ ...base, techlead: 'Lead', members: ['Alice', 'Bob'], launch }) as Config

/** A unit of a test definition: its id alone, or with the unit it is in and whether it has a team of its own. */
type UnitSpec = string | { readonly id: string; readonly parent?: string; readonly team?: true }
const unitOf = (spec: UnitSpec): Record<string, unknown> =>
  typeof spec === 'string'
    ? { id: spec, label: spec }
    : { id: spec.id, label: spec.id, ...(spec.parent === undefined ? {} : { parent: spec.parent }), ...(spec.team === true ? { team: { node: 'https://app.example.com' } } : {}) }

/** The org `acme` with the unit `app` and the given agents (an agent is `[id, unit]`). */
const definitionOf = (w: World, agents: readonly (readonly [string, string | null])[], units: readonly UnitSpec[] = ['app', 'other']): Record<string, unknown> => ({
  ...w.definition,
  units: units.map(unitOf),
  agents: agents.map(([id, unit]) => ({ id, label: id, ...(unit === null ? {} : { unit }) })),
})
const AGENTS = [['lead', 'app'], ['alice', 'app'], ['bob', 'app']] as const

/** A state directory that holds the given definition, as the op would keep it, and the configuration that pins the world's root key. */
function kept(agents: readonly (readonly [string, string | null])[], units?: readonly UnitSpec[], extra: Partial<Config> = {}) {
  const w = world()
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-org-state-')))
  writeDefinition(p.talk, 3, w.signedDefinition(definitionOf(w, agents, units)))
  return { w, p, config: { ...talkConfig(parsed, w), ...extra } as Config }
}
const read = (state: ReturnType<typeof kept>) => readOrg(state.p.talk, state.config)
const rules = (state: ReturnType<typeof kept>): readonly string[] => lintOrg(read(state), state.config).map((finding) => `${finding.rule} ${finding.severity} ${finding.subject}`)

describe('the members the harness runs against the agents of the unit in the org definition', () => {
  it('finds nothing when they are the same, whatever the case of the names', () => {
    assert.deepEqual(rules(kept(AGENTS)), [])
    assert.deepEqual(rules(kept([['LEAD', 'app'], ['aLiCe', 'app'], ['BOB', 'app']])), [])
  })

  it('names a member that is not an agent of the unit, high, with the agent entry that adds it', () => {
    const state = kept([['lead', 'app'], ['alice', 'app']])
    assert.deepEqual(rules(state), ['M-ORG-MEMBER-MISSING high Bob'])
    const [finding] = lintOrg(read(state), state.config)
    assert.match(finding?.message ?? '', /^The harness runs Bob, who is not an agent of the unit app in the org definition \(version 3\)$/)
    assert.match(finding?.fix ?? '', /^Add the agent \{"id":"bob","label":"Bob","unit":"app"\} to the next definition version/)
  })

  it('names an agent of the unit that the harness does not run, and leaves the agents of other units alone', () => {
    assert.deepEqual(rules(kept([...AGENTS, ['carol', 'app'], ['dave', 'other'], ['erin', null]])), ['M-ORG-AGENT-UNRUN high carol'])
  })

  it('says that a member is an agent of another unit, or in none, as such', () => {
    const other = kept([['lead', 'app'], ['alice', 'app'], ['bob', 'other']])
    assert.match(whyNotInOrg(read(other), 'Bob') ?? '', /^Bob is an agent of the unit other, not of the unit app/)
    const none = kept([['lead', 'app'], ['alice', 'app'], ['bob', null]])
    assert.match(whyNotInOrg(read(none), 'Bob') ?? '', /^Bob is an agent in no unit, not of the unit app/)
    assert.match(whyNotInOrg(read(kept([['lead', 'app']])), 'Bob') ?? '', /^Bob is not an agent of the org, not of the unit app/)
  })

  describe('the reach of the team: its unit, and the units below it with no team of their own', () => {
    // `app` is the team; `tools` and `lint` (under `tools`) have no team; `mobile` has one, and `ios` is under it.
    const UNITS: readonly UnitSpec[] = [
      { id: 'app', team: true },
      { id: 'tools', parent: 'app' },
      { id: 'lint', parent: 'tools' },
      { id: 'mobile', parent: 'app', team: true },
      { id: 'ios', parent: 'mobile' },
      'other',
    ]
    const withBob = (unit: string | null, ...more: readonly (readonly [string, string | null])[]) => kept([['lead', 'app'], ['alice', 'app'], ['bob', unit], ...more], UNITS)

    it('takes an agent of the team\'s own unit', () => {
      assert.deepEqual(rules(withBob('app')), [])
      assert.equal(whyNotInOrg(read(withBob('app')), 'Bob'), null)
    })

    it('takes a member whose unit has no team and is under the team\'s, and names no member missing for it', () => {
      assert.deepEqual(rules(withBob('tools')), [])
      assert.equal(whyNotInOrg(read(withBob('tools')), 'Bob'), null)
    })

    it('takes a member two units down with no team on the way', () => {
      assert.deepEqual(rules(withBob('lint')), [])
      assert.equal(whyNotInOrg(read(withBob('lint')), 'Bob'), null)
    })

    it('names an agent of a unit with no team below the team\'s that the harness does not run, and says which unit it is in', () => {
      const state = withBob('app', ['carol', 'tools'], ['dave', 'lint'])
      assert.deepEqual(rules(state), ['M-ORG-AGENT-UNRUN high carol', 'M-ORG-AGENT-UNRUN high dave'])
      const [carol] = lintOrg(read(state), state.config)
      assert.match(carol?.message ?? '', /^carol is an agent of the unit tools, which the team app speaks for, in the org definition \(version 3\) that the harness does not run$/)
    })

    it('leaves out the agents of a unit that has a team of its own, and those below it', () => {
      assert.deepEqual(rules(withBob('app', ['carol', 'mobile'], ['dave', 'ios'])), [])
      assert.deepEqual(rules(withBob('mobile')), ['M-ORG-MEMBER-MISSING high Bob'])
      assert.match(whyNotInOrg(read(withBob('ios')), 'Bob') ?? '', /^Bob is an agent of the unit ios of the team mobile, not of the unit app/)
    })

    it('takes no agent in no unit, in a unit the definition does not have, or in a unit that does not lead up to the team', () => {
      assert.deepEqual(rules(withBob('app', ['carol', null], ['dave', 'nowhere'], ['erin', 'other'])), [])
      assert.deepEqual(rules(withBob(null)), ['M-ORG-MEMBER-MISSING high Bob'])
      assert.deepEqual(rules(withBob('nowhere')), ['M-ORG-MEMBER-MISSING high Bob'])
    })

    it('does not loop on units that are each in the other', () => {
      const loop: readonly UnitSpec[] = [{ id: 'app', team: true }, { id: 'x', parent: 'y' }, { id: 'y', parent: 'x' }]
      assert.deepEqual(rules(kept([['lead', 'app'], ['alice', 'app'], ['bob', 'x']], loop)), ['M-ORG-MEMBER-MISSING high Bob'])
    })
  })

  describe('with sessions made for tickets', () => {
    const ticket = { worktrees: '/work/tickets', repos: { app: '/work/app' }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 6, requiredChecks: [] }
    const withWorker = (state: ReturnType<typeof kept>): ReturnType<typeof kept> => ({ ...state, config: { ...state.config, launch: { ...(state.config.launch ?? launch), ticket } } as Config })

    it('counts the unit\'s worker identity as run by the harness, so it is not an agent the harness does not run', () => {
      assert.deepEqual(rules(withWorker(kept([...AGENTS, ['appworker', 'app']]))), [])
      assert.deepEqual(rules(kept([...AGENTS, ['appworker', 'app']])), ['M-ORG-AGENT-UNRUN high appworker'])
    })

    it('names the worker identity as missing from the unit when the definition lacks it, with the agent entry that adds it', () => {
      const [finding, ...rest] = lintOrg(read(withWorker(kept(AGENTS))), withWorker(kept(AGENTS)).config)
      assert.equal(rest.length, 0)
      assert.deepEqual([finding?.rule, finding?.severity, finding?.subject], ['M-ORG-MEMBER-MISSING', 'high', 'AppWorker'])
      assert.match(finding?.fix ?? '', /"id":"appworker","label":"AppWorker","unit":"app"/)
    })
  })

  it('says that the unit is missing, once, and compares nothing else, since there is nothing to compare with', () => {
    const state = kept(AGENTS, ['other'])
    assert.deepEqual(rules(state), ['M-ORG-UNIT-MISSING high app'])
    assert.equal(whyNotInOrg(read(state), 'Bob'), null)
  })

  it('takes the unit from orgUnit before the name of the team', () => {
    const state = kept([['lead', 'platform'], ['alice', 'platform'], ['bob', 'platform'], ['carol', 'app']], ['app', 'platform'], { orgUnit: 'platform' })
    assert.deepEqual(rules(state), [])
    assert.deepEqual(rules({ ...state, config: { ...state.config, orgUnit: undefined } as Config }).toSorted(), ['M-ORG-AGENT-UNRUN high carol', 'M-ORG-MEMBER-MISSING high Alice', 'M-ORG-MEMBER-MISSING high Bob', 'M-ORG-MEMBER-MISSING high Lead'])
  })

  it('says only that nothing could be compared, low, when the definition cannot be read', () => {
    const state = kept(AGENTS)
    const other = ed25519Signer()
    const unsigned = world()
    writeDefinition(state.p.talk, 4, unsigned.signedDefinition(definitionOf(unsigned, AGENTS), other))
    for (const [name, one] of [
      ['talk is off', { ...state, config: { ...parsed, orgUnit: 'app' } as Config }],
      ['nothing is kept', { ...state, p: paths(mkdtempSync(join(tmpdir(), 'scrum-org-empty-'))) }],
      ['not signed by the pinned key', state],
      ['the team has no unit', { ...state, config: { ...state.config, runtime: { ...state.config.runtime, talk: undefined } } as Config }],
    ] as const) {
      const found = lintOrg(read(one), one.config)
      assert.deepEqual(found.map((finding) => [finding.rule, finding.severity]), [['M-ORG-UNREAD', 'low']], name)
    }
  })

  it('reaches the lead through lint, from the state directory', () => {
    const state = kept([['lead', 'app'], ['alice', 'app']])
    const result = lintAll(loadContext(state.p, state.config, NOW, fakePorts().sessions, null))
    assert.deepEqual(result.active.filter((finding) => finding.rule.startsWith('M-ORG')).map((finding) => `${finding.rule} ${finding.subject}`), ['M-ORG-MEMBER-MISSING Bob'])
  })
})

describe('scrum member start and a member that is not in the org definition', () => {
  const LAUNCHERS = { 'claude-code': claudeCodeLauncher, codex: codexLauncher }
  const portsOf = (started: LaunchPlan[]) => fakePorts({ members: { windows: () => ['home'], start: (_s: string, plan: LaunchPlan) => void started.push(plan), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }, launchers: LAUNCHERS })
  const depsOf = (state: ReturnType<typeof kept>): WatchdogDeps => ({ startFailuresPath: state.p.startFailures, paths: state.p, now: () => NOW, sleep: () => undefined, signals: () => [] })
  const start = (state: ReturnType<typeof kept>, args: readonly string[], flags: Record<string, string | true> = {}) => {
    const started: LaunchPlan[] = []
    const text = memberCommand(state.config, portsOf(started), ['start', ...args], flags, depsOf(state))
    return { text, started: started.map((plan) => plan.name) }
  }
  const acksOf = (state: ReturnType<typeof kept>): readonly { rule: string; subject: string; until: string; reason: string }[] => {
    try {
      return JSON.parse(readFileSync(state.p.acks, 'utf8'))
    } catch {
      return []
    }
  }
  const missingBob = (): ReturnType<typeof kept> => kept([['lead', 'app'], ['alice', 'app']])

  it('does not start it, and names the agent the definition lacks and the way to start it anyway; the others start', () => {
    const state = missingBob()
    const { text, started } = start(state, ['Alice', 'Bob'])
    assert.deepEqual(started, ['Alice'])
    assert.match(text, /Bob: not started: Bob is not an agent of the org, not of the unit app \(definition version 3\)\. The next definition version needs the agent \{"id":"bob","label":"Bob","unit":"app"\}\. To start it anyway for an hour, with a reason: scrum member start Bob --not-in-org "<reason>"/)
    assert.match(text, /Alice: started/)
    assert.deepEqual(acksOf(state), [])
  })

  it('starts it with --not-in-org and a reason, and leaves an acknowledgement of its finding for an hour', () => {
    const state = missingBob()
    const { text, started } = start(state, ['Bob'], { 'not-in-org': 'the owner signs it tomorrow' })
    assert.deepEqual(started, ['Bob'])
    assert.match(text, /Bob: started/)
    assert.deepEqual(acksOf(state).map((ack) => [ack.rule, ack.subject, ack.until, ack.reason]), [['M-ORG-MEMBER-MISSING', 'Bob', new Date(NOW.getTime() + 3_600_000).toISOString(), 'the owner signs it tomorrow']])
    const active = lintAll(loadContext(state.p, state.config, NOW, fakePorts().sessions, null))
    assert.equal(active.active.some((finding) => finding.rule === 'M-ORG-MEMBER-MISSING'), false)
    assert.equal(active.acked.some((finding) => finding.rule === 'M-ORG-MEMBER-MISSING' && finding.subject === 'Bob'), true)
  })

  it('does not take --not-in-org without a reason, for --all, or for a member that is in the definition', () => {
    const state = missingBob()
    assert.match(start(state, ['Bob'], { 'not-in-org': true }).text, /Bob: not started: --not-in-org needs a reason/)
    const all = start(state, [], { all: true, 'not-in-org': 'because' })
    assert.deepEqual(all.started.toSorted(), ['Alice', 'Lead'])
    assert.match(all.text, /Bob: not started: --not-in-org is for one named member, not for --all/)
    assert.deepEqual(acksOf(state), [])
    const listed = start(state, ['Alice'], { 'not-in-org': 'unneeded' })
    assert.deepEqual(listed.started, ['Alice'])
    assert.deepEqual(acksOf(state), [])
  })

  it('records nothing for --dry-run, and still says what it would not start', () => {
    const state = missingBob()
    assert.match(start(state, ['Bob'], { 'dry-run': true }).text, /Bob: not started: Bob is not an agent of the org/)
    assert.equal(start(state, ['Bob'], { 'dry-run': true, 'not-in-org': 'because' }).started.length, 0)
    assert.deepEqual(acksOf(state), [])
  })

  it('does not stop a start when the definition is not read or does not have the unit (those are findings)', () => {
    assert.deepEqual(start({ ...missingBob(), p: paths(mkdtempSync(join(tmpdir(), 'scrum-org-empty-'))) }, ['Bob']).started, ['Bob'])
    assert.deepEqual(start(kept(AGENTS, ['other']), ['Bob']).started, ['Bob'])
    assert.deepEqual(start({ ...missingBob(), config: { ...parsed } as Config }, ['Bob']).started, ['Bob'])
  })
})

describe('an orgUnit that is not the team\'s name', () => {
  const on = kept(AGENTS).config
  const found = (config: Config) => lintUnitSplit(config).map((finding) => `${finding.rule} ${finding.severity} ${finding.subject}`)

  it('property: M-ORG-UNIT-SPLIT, medium, for an orgUnit that differs from the team while messages are on, and nothing else', () => {
    for (const orgUnit of [undefined, 'app', 'platform', 'App', '']) {
      const expected = orgUnit !== undefined && orgUnit !== 'app' ? [`M-ORG-UNIT-SPLIT medium ${orgUnit}`] : []
      assert.deepEqual(found({ ...on, orgUnit } as Config), expected, JSON.stringify(orgUnit))
    }
  })

  it('says nothing while messages are off, since nothing reads custody then', () => {
    assert.deepEqual(found({ ...parsed, orgUnit: 'platform' } as Config), [])
    assert.deepEqual(found({ ...on, runtime: { ...on.runtime, talk: undefined } } as Config), [])
  })

  it('names both units and what to do, and reaches the lead through lint', () => {
    const [finding] = lintUnitSplit({ ...on, orgUnit: 'platform' } as Config)
    assert.match(finding?.message ?? '', /orgUnit is platform.*runtime\.talk is app/)
    assert.match(finding?.fix ?? '', /take `orgUnit` out|orgUnit/)
    const state = kept([['lead', 'platform'], ['alice', 'platform'], ['bob', 'platform']], ['app', 'platform'], { orgUnit: 'platform' })
    const result = lintAll(loadContext(state.p, state.config, NOW, fakePorts().sessions, null))
    assert.deepEqual(result.active.filter((one) => one.rule.startsWith('M-ORG')).map((one) => `${one.rule} ${one.subject}`), ['M-ORG-UNIT-SPLIT platform'])
  })
})
