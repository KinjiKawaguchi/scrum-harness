import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { removeScratch } from '../src/adapters/git/scratch.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { LaunchPlan, PullRequestRead, TicketRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { envOf, parseScratch, parseSessionEnv, scratchFolders } from '../src/tickets/build-config.ts'
import { parseTicket } from '../src/tickets/config.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { endTicketSessions } from '../src/tickets/refresh.ts'
import { saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { startTicket } from '../src/tickets/start.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-build-'))
const worktrees = join(dir, 'tickets')
const ENV = { '*': { CARGO_INCREMENTAL: '0' }, app: { CARGO_TARGET_DIR: '/var/tmp/builds/{name}', CARGO_PROFILE_DEV_DEBUG: 'line-tables-only' } }
const SCRATCH = ['/var/tmp/builds/{name}']
const configOf = (extra: object = {}) =>
  parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch: { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket: { worktrees, repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 4, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'], env: ENV, scratch: SCRATCH, ...extra } } }) as Config

const open: TicketRead = { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }
const record = (number: number, extra: Partial<TicketSession> = {}): TicketSession => ({ name: `app-${number}`, ticket: { repo: 'app', number }, branch: `ticket/app-${number}`, base: 'main', worktree: join(worktrees, `app-${number}`), startedAt: '2026-10-07T00:00:00.000Z', ...extra })

function world(pr: PullRequestRead | 'none' = 'none', windows: readonly string[] = []) {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-build-state-')))
  let time = NOW.getTime()
  const signal = (name: string) => ({ sessionId: name, name, state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 864_000_000).toISOString(), isAlive: true, nameSince: null })
  const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: (milliseconds) => void (time += milliseconds), signals: () => [signal('app-42'), signal('app-7')], machine: 'box' }
  const started: LaunchPlan[] = []
  const scratch: string[] = []
  const made = new Set<string>()
  const ports = fakePorts({
    launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
    members: { windows: () => windows, start: (_s: string, plan: LaunchPlan) => void started.push(plan), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
    tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => open, pullRequestOf: () => pr },
    worktrees: fakeWorktrees({ add: (request) => { mkdirSync(request.dir, { recursive: true }); made.add(request.dir) }, state: (d) => (made.has(d) ? 'clean' : null), remove: (_r, d) => void made.delete(d), removeScratch: (path) => (scratch.push(path), [path]) }),
  })
  return { p, deps, ports, started, scratch }
}

describe('what a session is started with', () => {
  it('sets the variables for every repository, then the repository\'s own, with the name and repository filled in', () => {
    assert.deepEqual(envOf(ENV, 'app', 'app-42'), { CARGO_INCREMENTAL: '0', CARGO_TARGET_DIR: '/var/tmp/builds/app-42', CARGO_PROFILE_DEV_DEBUG: 'line-tables-only' })
    assert.deepEqual(envOf(ENV, 'other', 'other-1'), { CARGO_INCREMENTAL: '0' })
    assert.deepEqual(envOf(ENV, 'example-org/app', 'app-42'), envOf(ENV, 'app', 'app-42'))
    assert.deepEqual(envOf({ app: { A: 'short' }, 'example-org/app': { A: 'full' } }, 'example-org/app', 'app-1'), { A: 'full' })
    assert.deepEqual(envOf(undefined, 'app', 'app-42'), {})
    assert.deepEqual(envOf({ '*': { A: 'x' }, app: { A: 'y-{repo}' } }, 'app', 'app-1'), { A: 'y-app' })
  })

  it('reaches the session\'s environment, under the harness\'s own variables', () => {
    const w = world()
    const config = configOf({ env: { '*': { SOMETHING: '1' }, app: { CARGO_TARGET_DIR: '/var/tmp/builds/{name}' } } })
    assert.match(startTicket(config, w.ports, w.deps, 'app#42', false), /^app-42: started/)
    const env = w.started[0]?.env ?? {}
    assert.equal(env.CARGO_TARGET_DIR, '/var/tmp/builds/app-42')
    assert.equal(env.SOMETHING, '1')
    assert.equal(env.SCRUM_NAME, 'app-42')
  })

  it('refuses a variable the harness sets or that changes whose session it is, and values that are not text', () => {
    for (const bad of ['SCRUM_NAME', 'SCRUM_STATE_DIR', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'PATH', 'HOME', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'bad name', '1X']) {
      assert.equal(parseSessionEnv({ app: { [bad]: 'x' } }), null, bad)
    }
    assert.equal(parseSessionEnv({ app: { A: 3 } }), null)
    assert.equal(parseSessionEnv({ app: { A: 'a\nb' } }), null)
    assert.equal(parseSessionEnv({ app: { A: 'x'.repeat(301) } }), null)
    assert.equal(parseSessionEnv([]), null)
    assert.deepEqual(parseSessionEnv(ENV), ENV)
  })
})

describe('the folders removed with a session', () => {
  it('takes only a folder ending in {name} below a parent at least two folders deep, with nothing else in it', () => {
    assert.deepEqual(parseScratch(SCRATCH), SCRATCH)
    assert.deepEqual(parseScratch(['~/cache/builds/{name}']), ['~/cache/builds/{name}'])
    for (const bad of ['/{name}', '/tmp/{name}', '/var/tmp/builds', '/var/tmp/{name}/x', '/var/tmp/b/{name}-x', 'var/tmp/builds/{name}', '/var/tmp/../x/{name}', '/var/tmp/b/*/{name}', '/var/{x}/b/{name}', '/var//b/{name}']) {
      assert.equal(parseScratch([bad]), null, bad)
    }
    assert.equal(parseScratch(['/var/tmp/b/{name}', '/var/tmp/b/{name}']), null)
    assert.equal(parseScratch('/var/tmp/b/{name}'), null)
    assert.deepEqual(scratchFolders(SCRATCH, 'app-42'), ['/var/tmp/builds/app-42'])
  })

  it('removes the folder and the ones named like it with a letter after a hyphen, and no other session\'s', () => {
    const root = mkdtempSync(join(tmpdir(), 'scrum-scratch-'))
    for (const name of ['app-4', 'app-4-mutants', 'app-4-12', 'app-40', 'app-4x', 'other']) {
      mkdirSync(join(root, name))
      writeFileSync(join(root, name, 'file'), 'x')
    }
    assert.deepEqual(removeScratch(join(root, 'app-4')).map((one) => one.slice(root.length + 1)).sort(), ['app-4', 'app-4-mutants'])
    for (const kept of ['app-4-12', 'app-40', 'app-4x', 'other']) assert.ok(existsSync(join(root, kept)), kept)
    assert.deepEqual(removeScratch(join(root, 'app-4')), [])
    assert.deepEqual(removeScratch(join(root, 'nowhere', 'app-4')), [])
  })

  it('go with the worktree when the session is over, and are named in what is told', () => {
    const merged: PullRequestRead = { number: 9, state: 'merged', labels: [], checks: {} }
    const w = world(merged)
    saveTicketSessions(w.p.ticketSessions, [record(42)])
    mkdirSync(record(42).worktree, { recursive: true })
    const lines = endTicketSessions(configOf(), w.ports, w.deps)
    assert.deepEqual(w.scratch, ['/var/tmp/builds/app-42'])
    assert.match(lines.join('\n'), /the session has ended.*removed 1 build folder of it/)
  })

  it('stay while the worktree holds work that is not pushed, and while the session goes on', () => {
    const merged: PullRequestRead = { number: 9, state: 'merged', labels: [], checks: {} }
    const kept = world(merged)
    saveTicketSessions(kept.p.ticketSessions, [record(42)])
    const unfinished = { ...kept.ports, worktrees: { ...kept.ports.worktrees, state: () => 'unfinished' as const } }
    endTicketSessions(configOf(), unfinished, kept.deps)
    assert.deepEqual(kept.scratch, [])
    const going = world('none', ['app-7'])
    saveTicketSessions(going.p.ticketSessions, [record(7)])
    endTicketSessions(configOf(), going.ports, going.deps)
    assert.deepEqual(going.scratch, [])
  })
})

describe('env and scratch in the configuration', () => {
  const raw = { worktrees: '/w', repos: { app: '/r' }, agent: 'AppWorker' }
  it('are optional, and refused when they are not safe', () => {
    assert.deepEqual(parseTicket({ ...raw, env: ENV, scratch: SCRATCH })?.scratch, SCRATCH)
    assert.equal(parseTicket(raw)?.env, undefined)
    assert.equal(parseTicket({ ...raw, env: { app: { PATH: '/x' } } }), null)
    assert.equal(parseTicket({ ...raw, scratch: ['/tmp/{name}'] }), null)
  })
})
