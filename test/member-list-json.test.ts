import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import type { Config } from '../src/config.ts'
import { memberCommand } from '../src/members/command.ts'
import { parseLaunch } from '../src/members/config.ts'
import type { MemberEntry } from '../src/members/list-json.ts'
import type { WatchdogDeps } from '../src/members/lifecycle.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-list-json-'))
const minutesAgo = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const live = (name: string, state: SessionSignal['state']): SessionSignal => ({ sessionId: `s-${name}`, name, state, since: minutesAgo(10), updatedAt: minutesAgo(1), isAlive: true, nameSince: null })

const members = { TechLead: { dir }, SWE1: { dir }, SWE2: { dir }, CodexA: { dir, product: 'codex' } }
const configWith = (extra: object = {}): Config => ({ ...base, techlead: 'TechLead', members: ['SWE1', 'SWE2', 'CodexA'], launch: parseLaunch({ tmuxSession: 'team', ...extra, members }) })

describe('scrum member list --json', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-list-json-state-')))
  })

  const run = (config: Config, flags: Record<string, string | true> = { json: true }, hasMcp: Record<string, boolean | null> = {}): string => {
    const signals = [live('TechLead', 'busy'), live('SWE1', 'idle')]
    const ports = fakePorts({
      members: { windows: () => ['home', 'TechLead', 'SWE1', 'CodexA'], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
      sessions: { find: () => ({ name: null, pid: null }), signals: () => signals, hasMcpEntry: (id) => hasMcp[id.slice(2)] ?? null },
      launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
    })
    const deps: WatchdogDeps = { startFailuresPath: p.startFailures, memberSourcesPath: p.memberSources, paths: p, now: () => NOW, sleep: () => undefined, signals: () => signals }
    return memberCommand(config, ports, ['list'], flags, deps)
  }
  const entries = (config: Config = configWith(), hasMcp: Record<string, boolean | null> = {}) => JSON.parse(run(config, { json: true }, hasMcp)) as MemberEntry[]
  const byName = (list: readonly MemberEntry[], name: string): MemberEntry => list.find((one) => one.name === name) as MemberEntry

  it('has one object for each member of the configuration, the lead first, with the fields the forecast reads', () => {
    writeJson(p.memberSources, [{ name: 'TechLead', source: 'acct-a', state: 'under', at: NOW.toISOString() }])
    writeJson(p.memberStandby, [{ name: 'SWE1', reason: "pacing the week's usage", since: minutesAgo(30), by: 'TechLead' }])
    const list = entries(configWith({ mcp: { org: 'acme', team: 'app' } }), { TechLead: false, SWE1: true })
    assert.deepEqual(list.map((one) => one.name), ['TechLead', 'SWE1', 'SWE2', 'CodexA'])
    assert.deepEqual(byName(list, 'TechLead'), { name: 'TechLead', role: 'lead', running: true, state: 'busy', source: 'acct-a', tool: 'claude', standby: null, agencyMcp: false })
    assert.deepEqual(byName(list, 'SWE1'), { name: 'SWE1', role: 'member', running: true, state: 'idle', source: null, tool: 'claude', standby: { reason: "pacing the week's usage", since: minutesAgo(30) }, agencyMcp: true })
    assert.deepEqual(byName(list, 'SWE2'), { name: 'SWE2', role: 'member', running: false, state: 'not running', source: null, tool: 'claude', standby: null, agencyMcp: null })
    assert.deepEqual(byName(list, 'CodexA'), { name: 'CodexA', role: 'member', running: true, state: 'unknown', source: null, tool: 'codex', standby: null, agencyMcp: null })
  })

  it('gives no source to a member that does not run, was refused, or has none recorded, and the source of a running one', () => {
    writeJson(p.memberSources, [
      { name: 'SWE1', source: 'acct-b', state: 'under', at: NOW.toISOString() },
      { name: 'SWE2', source: 'acct-b', state: 'under', at: NOW.toISOString() },
      { name: 'CodexA', source: '', state: 'refused', at: NOW.toISOString(), reason: 'every source is at its limit' },
    ])
    const list = entries()
    assert.deepEqual(list.map((one) => one.source), [null, 'acct-b', null, null])
  })

  it('says null for the MCP entry when the team has none, though a session could be read', () => {
    assert.deepEqual(entries(configWith(), { TechLead: true, SWE1: true }).map((one) => one.agencyMcp), [null, null, null, null])
  })

  it('is an array of objects with the fields and no others, as JSON', () => {
    const text = run(configWith())
    assert.equal(text.startsWith('['), true)
    for (const one of JSON.parse(text) as object[]) assert.deepEqual(Object.keys(one).toSorted(), ['agencyMcp', 'name', 'role', 'running', 'source', 'standby', 'state', 'tool'])
  })

  it('leaves the text list as it was when --json is not given, and names the flag in the usage', () => {
    const text = run(configWith(), {})
    assert.match(text, /^TechLead\s+lead\s+running \(busy\)/m)
    assert.match(text, /listed but not running: SWE2/)
    assert.doesNotMatch(text, /^\[/)
    assert.match(memberCommand(configWith(), fakePorts(), [], {}), /scrum member list \[--json\]/)
  })

  it('is asked for by --json alone: a value given to it is no request for JSON', () => {
    assert.doesNotMatch(run(configWith(), { json: 'yes' }), /^\[/)
  })

  it('names a window that is not in the configuration in the text only, since the entries are the configuration\'s members', () => {
    assert.match(run(configWith(), {}), /running but not in the configuration: home/)
    assert.equal(entries().some((one) => one.name === 'home'), false)
  })
})
