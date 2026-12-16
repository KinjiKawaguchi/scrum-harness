import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { LaunchPlan, TicketRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { writeDefinition } from '../src/talk/store.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { endTicketSessions } from '../src/tickets/refresh.ts'
import { readTicketSessions, saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { startTicket } from '../src/tickets/start.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'
import { talkConfig, world as talkWorld } from './talk-fixture.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-org-launch-'))
const worktrees = join(dir, 'tickets')
const ticket = { worktrees, repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 4, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'] }
const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket }
const parsed = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch }) as Config
const open: TicketRead = { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }

/** The unit `app` (a team), and the team `platform` with its unit `android`, where the definition places Bob. */
const UNITS = [{ id: 'app', label: 'app', team: { node: 'https://app.example.com' } }, { id: 'platform', label: 'platform', team: { node: 'https://platform.example.com' } }, { id: 'android', label: 'android', parent: 'platform' }]
const AGENTS = [['lead', 'app'], ['alice', 'app'], ['appworker', 'app'], ['bob', 'android']] as const

/** A state directory that keeps a signed definition with the given agents, and the configuration that pins its root key. */
function kept(agents: readonly (readonly [string, string])[] = AGENTS) {
  const w = talkWorld()
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-org-launch-state-')))
  writeDefinition(p.talk, 3, w.signedDefinition({ ...w.definition, units: UNITS, agents: agents.map(([id, unit]) => ({ id, label: id, unit })) }))
  return { p, config: talkConfig(parsed, w) }
}

function host(windows: string[] = ['home']) {
  const started: LaunchPlan[] = []
  const made = new Set<string>()
  const ports = fakePorts({
    launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
    members: { windows: () => windows, start: (_s: string, plan: LaunchPlan) => void (started.push(plan), windows.push(plan.name)), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
    tickets: { read: () => open, pullRequestOf: () => 'none' },
    worktrees: fakeWorktrees({ add: (request) => { mkdirSync(request.dir, { recursive: true }); made.add(request.dir) }, state: (d) => (made.has(d) ? 'clean' : null) }),
    machine: { read: () => ({ freeMemoryMB: 8192, freeDiskMB: 100_000, loadPerCpu: 0 }) },
  })
  return { started, ports }
}

function depsOf(p: ReturnType<typeof paths>, starter?: string): TicketDeps {
  let time = NOW.getTime()
  const signal = (name: string) => ({ sessionId: name, name, state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 86_400_000).toISOString(), isAlive: true, nameSince: null })
  return { startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: (ms) => void (time += ms), signals: () => ['app-1', 'app-42'].map(signal), machine: 'box', ...(starter === undefined ? {} : { starter }) }
}

const record = (extra: Partial<TicketSession> = {}): TicketSession => ({ name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'ticket/app-1', base: 'main', worktree: join(worktrees, 'app-1'), startedAt: '2026-10-07T00:00:00.000Z', ...extra })

describe('a ticket session and the org definition', () => {
  it('starts a ticket as a member the definition places in the team, and keeps the member in the record', () => {
    const { p, config } = kept()
    const h = host()
    assert.match(startTicket(config, h.ports, depsOf(p, 'Alice'), 'app#42', false), /^app-42: started/)
    assert.deepEqual(readTicketSessions(p.ticketSessions).map((one) => [one.name, one.member]), [['app-42', 'Alice']])
  })

  it('refuses a ticket started as a member of another team, naming the team the definition places it in, and starts nothing', () => {
    const { p, config } = kept()
    const h = host()
    for (const isDryRun of [true, false]) {
      const text = startTicket(config, h.ports, depsOf(p, 'Bob'), 'app#42', isDryRun)
      assert.match(text, /^app-42: not started: the org definition does not place it in this team: Bob is an agent of the unit android of the team platform, not of the unit app \(definition version 3\)/)
    }
    assert.equal(h.started.length, 0)
    assert.deepEqual(readTicketSessions(p.ticketSessions), [])
  })

  it('refuses every ticket while the Worker the sessions run as is not an agent of the team', () => {
    const { p, config } = kept([['lead', 'app'], ['alice', 'app'], ['appworker', 'platform']])
    const h = host()
    assert.match(startTicket(config, h.ports, depsOf(p), 'app#42', false), /not started: the org definition does not place it in this team: AppWorker is an agent of the unit platform, not of the unit app/)
    assert.equal(h.started.length, 0)
  })

  it('starts as before when no definition is kept: that is M-ORG-UNREAD, not a refusal', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-org-launch-none-')))
    assert.match(startTicket(kept().config, host().ports, depsOf(p, 'Bob'), 'app#42', false), /^app-42: started/)
  })

  it('does not start again a stopped session whose member the definition places elsewhere, and leaves a running one running', () => {
    const { p, config } = kept()
    mkdirSync(join(worktrees, 'app-1'), { recursive: true })
    saveTicketSessions(p.ticketSessions, [record({ member: 'Bob' })])
    const stopped = host([])
    assert.match(endTicketSessions(config, stopped.ports, depsOf(p)).join('\n'), /could not be started again: app-1: not started: the org definition does not place it in this team: Bob/)
    assert.equal(stopped.started.length, 0)
    saveTicketSessions(p.ticketSessions, [record({ member: 'Bob' })])
    const running = host(['app-1'])
    endTicketSessions(config, running.ports, depsOf(p))
    assert.deepEqual([running.started.length, readTicketSessions(p.ticketSessions).map((one) => [one.name, one.deadSince])], [0, [['app-1', undefined]]])
  })
})

describe('the members op and the ticket sessions', () => {
  const call = JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'members' })
  it('lists each running ticket session with its ticket, the member it runs as (the Worker when none was named), and its source', () => {
    const { p, config } = kept()
    saveTicketSessions(p.ticketSessions, [
      record({ member: 'Alice', source: 'acct-a' }),
      { ...record(), name: 'app-2', ticket: { repo: 'app', number: 2 } },
      { ...record(), name: 'app-3', ticket: { repo: 'app', number: 3 } },
      { ...record({ isHandedOver: true }), name: 'app-4', ticket: { repo: 'app', number: 4 } },
    ])
    const output = runRuntime(call, { p, config, now: NOW, spawnRefresh: () => undefined, spawnUsageIndex: () => undefined, ports: host(['app-1', 'app-2', 'app-4']).ports })
    assert.deepEqual(JSON.parse(output.stdout).result.tickets, [
      { name: 'app-1', ticket: 'app#1', member: 'Alice', source: 'acct-a' },
      { name: 'app-2', ticket: 'app#2', member: 'AppWorker', source: null },
    ])
  })
})
