import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { hooksProblem, withCodexHooks } from '../src/adapters/codex/hooks-on.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import type { Run } from '../src/adapters/run.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { memberCommand } from '../src/members/command.ts'
import type { LaunchPlan, Ports, PullRequestRead, TicketRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { endTicketSessions } from '../src/tickets/refresh.ts'
import { saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { startTicket } from '../src/tickets/start.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const ON = 'goals   stable   true\nhooks   stable   true\n'
const OFF = 'goals   stable   true\nhooks   stable   false\nplugin_hooks   removed   true\n'
type Answer = ReturnType<Run>
const says = (stdout: string): Answer => ({ status: 0, stdout, stderr: '' })
const UNKNOWN: Answer = { status: 1, stdout: '', stderr: 'Error: Unknown feature flag: hooks\n' }

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-codex-hooks-')))
const worktrees = join(dir, 'tickets')
const ticket = { worktrees, repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'] }
const codex = { dir, product: 'codex' }
const teamWith = (extra: Record<string, unknown> = {}): Config =>
  parseConfig({ ...base, techlead: 'Lead', members: ['CodexA', 'CodexB', 'ClaudeC'], launch: { tmuxSession: 'team', members: { Lead: { dir }, CodexA: codex, CodexB: { ...codex, user: 'team-app' }, ClaudeC: { dir } }, ticket: { ...ticket, ...extra } } }) as Config
const team = teamWith()
const read: TicketRead = { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }
const givenBack: PullRequestRead = { number: 7, state: 'open', labels: [], checks: { 'pr-result': 'success' } }
const kept: TicketSession = { name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'ticket/app-42', base: 'main', worktree: join(worktrees, 'app-42'), startedAt: '2026-12-05T00:00:00.000Z', member: 'CodexA' }

/** A team's machine whose Codex gives `answer` when it is asked for its features: what was started there, and what Codex was asked. */
function machine(answer: Answer, pullRequest: PullRequestRead | 'none' = 'none') {
  const started: LaunchPlan[] = []
  const asked: (readonly string[])[] = []
  const made = new Set<string>()
  const run: Run = (command, args) => (asked.push([command, ...args]), answer)
  const host = withCodexHooks({ windows: () => ['home'], start: (_session, plan) => void started.push(plan), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }, run)
  const ports: Ports = fakePorts({
    launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
    members: host,
    tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => read, pullRequestOf: () => pullRequest },
    worktrees: fakeWorktrees({ add: (request) => { mkdirSync(request.dir, { recursive: true }); made.add(request.dir) }, state: (one) => (made.has(one) ? 'clean' : null) }),
  })
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-codex-hooks-state-')))
  let time = NOW.getTime()
  const alive = (name: string) => ({ sessionId: name, name, state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 86_400_000).toISOString(), isAlive: true, nameSince: null })
  const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: (milliseconds) => void (time += milliseconds), signals: () => ['app-42', 'CodexA'].map(alive), machine: 'box', starter: 'CodexA' }
  return { started, asked, ports, deps, p }
}
type Machine = ReturnType<typeof machine>

/** Each way the harness has to start a Codex session. A new one is a row here. */
const WAYS: readonly { readonly name: string; readonly pullRequest?: PullRequestRead; readonly start: (m: Machine) => string }[] = [
  { name: 'a member', start: (m) => memberCommand(team, m.ports, ['start', 'CodexA'], { 'no-wait': true }) },
  { name: 'a member that is watched as it starts', start: (m) => memberCommand(team, m.ports, ['start', 'CodexA'], {}, m.deps) },
  { name: 'a member of another user', start: (m) => memberCommand(team, m.ports, ['start', 'CodexB'], {}) },
  { name: 'a ticket session', start: (m) => startTicket(team, m.ports, m.deps, 'app#42', false) },
  { name: 'a ticket session that another machine asked for', start: (m) => startTicket(team, m.ports, { ...m.deps, isForwarded: true }, 'app#42', false) },
  { name: 'a ticket session of another user', start: (m) => startTicket(teamWith({ machines: { desk: { hostname: 'box', user: 'team-app' } } }), m.ports, m.deps, 'app#42', false) },
  { name: 'a ticket session that had stopped', start: (m) => (saveTicketSessions(m.p.ticketSessions, [kept]), endTicketSessions(team, m.ports, m.deps).join('\n')) },
  { name: 'a ticket session that was given back', pullRequest: givenBack, start: (m) => (saveTicketSessions(m.p.ticketSessions, [{ ...kept, isHandedOver: true }]), endTicketSessions(team, m.ports, m.deps).join('\n')) },
]

const turnsOn = (argv: readonly string[]): boolean => argv.some((word, index) => word === '--enable' && argv[index + 1] === 'hooks')

describe('the hooks of a Codex session', () => {
  for (const { name, pullRequest, start } of WAYS) {
    it(`are on for ${name}, and Codex is asked first`, () => {
      const m = machine(says(ON), pullRequest)
      const text = start(m)
      assert.equal(m.started.length, 1, text)
      assert.equal(m.started[0]?.argv[0], 'codex')
      assert.ok(turnsOn(m.started[0]?.argv ?? []))
      assert.equal(m.asked.length, 1)
      assert.deepEqual(m.asked[0]?.slice(-7), ['codex', '--enable', 'hooks', '--disable', 'unified_exec_tty', 'features', 'list'])
    })

    it(`are missing for ${name} when Codex does not know them, so it is not started and says why`, () => {
      const m = machine(UNKNOWN, pullRequest)
      const text = start(m)
      assert.equal(m.started.length, 0)
      assert.match(text, /a Codex session starts only with the hooks of the harness on, and Codex did not say which features are on: Error: Unknown feature flag: hooks/)
    })
  }

  it('are asked for in the folder, with the environment and as the user of the session', () => {
    const own = machine(says(ON))
    memberCommand(team, own.ports, ['start', 'CodexA'], { 'no-wait': true })
    assert.deepEqual(own.asked[0]?.slice(0, 5), ['sh', '-c', 'cd "$0" && exec "$@"', dir, 'env'])
    assert.ok(own.asked[0]?.includes('SCRUM_NAME=CodexA'))
    const other = machine(says(ON))
    memberCommand(team, other.ports, ['start', 'CodexB'], {})
    assert.deepEqual(other.asked[0]?.slice(0, 6), ['sudo', '-n', '-H', '-u', 'team-app', '--'])
    assert.ok(other.asked[0]?.includes('SCRUM_NAME=CodexB'))
  })

  it('are not asked for when the session is one of Claude Code', () => {
    const m = machine(UNKNOWN)
    memberCommand(team, m.ports, ['start', 'ClaudeC'], {})
    assert.deepEqual([m.started.map((plan) => plan.argv[0]), m.asked], [['claude'], []])
  })
})

describe('why a Codex session is not started', () => {
  const plan = (argv: readonly string[]): LaunchPlan => ({ name: 'A', dir, env: {}, argv })
  const full = codexLauncher({ name: 'A', spec: {}, brief: 'Do the work' }, '/opt/scrum')

  it('is that its command line does not turn the hooks on, whatever Codex says', () => {
    const bare = ['codex', '--enable', 'goals', '--disable', 'hooks', 'hooks']
    assert.equal(hooksProblem(plan(bare), () => says(ON)), 'its command line has no --enable hooks')
    assert.equal(hooksProblem(plan(full), () => says(ON)), null)
  })

  it('is that Codex says they are off, says nothing of them, or does not answer', () => {
    for (const text of [OFF, '', 'hooks stable\n', 'my hooks stable true\n', 'hooks_extra stable true\n', 'hooks\ngoals stable true\n', 'hooks stable\ntrue\n']) assert.equal(hooksProblem(plan(full), () => says(text)), 'Codex does not say that its hooks are on', text)
    assert.equal(hooksProblem(plan(full), () => ({ status: null, stdout: ON, stderr: '' })), 'Codex did not say which features are on: goals stable true hooks stable true')
    assert.equal(hooksProblem(plan(full), () => ({ status: 127, stdout: '', stderr: '' })), 'Codex did not say which features are on')
  })

  it('is read from the program itself, run in the folder of the session', () => {
    const bin = mkdtempSync(join(tmpdir(), 'scrum-codex-bin-'))
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\n[ "$PWD" = "$EXPECTED" ] || exit 3\n[ "$1 $2 $5 $6" = "--enable hooks features list" ] || exit 4\necho "hooks  stable  $STATE"\n')
    chmodSync(join(bin, 'codex'), 0o755)
    const reasons: string[] = []
    const started: string[] = []
    const host = withCodexHooks({ windows: () => [], start: (_session, one) => void started.push(one.env.STATE ?? ''), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined })
    for (const STATE of ['true', 'false']) {
      try {
        host.start('team', { name: 'A', dir, argv: full, env: { STATE, EXPECTED: dir, PATH: `${bin}:/usr/bin:/bin` } })
      } catch (error) {
        reasons.push(error instanceof Error ? error.message : '')
      }
    }
    assert.deepEqual([started, reasons], [['true'], ['a Codex session starts only with the hooks of the harness on, and Codex does not say that its hooks are on. Update Codex, then start it again']])
  })
})

describe('the command line of a Codex session', () => {
  it('says of each hook it gives that it is on, by the name Codex has for it', () => {
    const argv = codexLauncher({ name: 'A', spec: {}, brief: 'Do the work' }, '/opt/scrum')
    const given = argv.flatMap((word) => (/^hooks\.([A-Z]\w+)=\[\{hooks=\[\{[^{}]*(?:\{[^{}]*\}[^{}]*)?\}\]\}\]$/.exec(word)?.[1] ?? []))
    const names = given.map((event) => event.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase())
    assert.deepEqual(names, ['session_start', 'user_prompt_submit', 'pre_tool_use', 'post_tool_use', 'stop', 'session_end'])
    const state = argv.filter((word) => word.startsWith('hooks.state='))
    assert.deepEqual(state, [`hooks.state={${names.map((name) => `"/<session-flags>/config.toml:${name}:0:0"={enabled=true}`).join(',')}}`])
    assert.equal(argv[argv.indexOf(state[0] ?? '') - 1], '-c')
  })
})

describe('the place where sessions are started', () => {
  it('is one host, which asks Codex, and no other source builds a command line of Codex', () => {
    const src = new URL('../src/', import.meta.url).pathname
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts')).map((file) => ({ file, text: readFileSync(join(src, file), 'utf8') }))
    const using = (word: RegExp): readonly string[] => files.filter(({ text }) => word.test(text)).map(({ file }) => file).sort()
    assert.deepEqual(using(/tmuxHost\(/), ['adapters/tmux/host.ts', 'wiring.ts'])
    assert.equal(files.find(({ file }) => file === 'wiring.ts')?.text.match(/(?<!withCodexHooks\()tmuxHost\(/), null)
    assert.deepEqual(using(/['"]--dangerously-bypass-hook-trust['"]/), ['adapters/codex/launch.ts'])
    assert.deepEqual(using(/\bcodexLauncher\b/), ['adapters/codex/launch.ts', 'wiring.ts'])
  })
})
