import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { LaunchPlan, TicketRead, WorktreeState } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { freeBranch, otherWorktreeOf, whyKept } from '../src/tickets/leftover-worktree.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { startTicket } from '../src/tickets/start.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-leftover-'))
const worktrees = join(dir, 'tickets')
const leftover = join(worktrees, 'app-9')
const ticket = { worktrees, repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'] }
const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket }
const config = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch }) as Config
const open: TicketRead = { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }
const taken = `git worktree add failed: fatal: 'ticket/app-42' is already used by worktree at '${leftover}'`

const session = (extra: Partial<TicketSession> = {}): TicketSession => ({ name: 'app-9', ticket: { repo: 'app', number: 9 }, branch: 'ticket/app-9', base: 'main', worktree: leftover, startedAt: '2026-12-05T00:00:00Z', ...extra }) as TicketSession

function depsOf(p: ReturnType<typeof paths>): TicketDeps {
  let time = NOW.getTime()
  const signal = (name: string) => ({ sessionId: name, name, state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 86_400_000).toISOString(), isAlive: true, nameSince: NOW.toISOString(), pid: 1, cwd: dir })
  return { startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: (milliseconds: number) => void (time += milliseconds), signals: () => [signal('app-42')], machine: 'box' } as unknown as TicketDeps
}

/** A start whose first `git worktree add` is refused because the branch is held by the leftover worktree, which is in the state given. */
function world(options: { state?: WorktreeState | null; windows?: readonly string[] | null; recorded?: readonly TicketSession[]; removeFails?: boolean } = {}) {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-leftover-state-')))
  saveTicketSessions(p.ticketSessions, options.recorded ?? [])
  const removed: string[] = []
  const added: string[] = []
  let isFreed = false
  const ports = fakePorts({
    launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
    members: { windows: () => options.windows === undefined ? ['home'] : options.windows, start: (_s: string, _plan: LaunchPlan) => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
    tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => open, pullRequestOf: () => 'none' },
    worktrees: fakeWorktrees({
      add: (request) => {
        if (!isFreed && added.length === 0) { added.push('refused'); throw new Error(taken) }
        added.push(request.dir)
        mkdirSync(request.dir, { recursive: true })
      },
      state: (d) => (d === leftover ? (options.state === undefined ? 'clean' : options.state) : added.includes(d) ? 'clean' : null),
      remove: (_repo, d) => { if (options.removeFails === true) throw new Error('contains modified files'); removed.push(d); isFreed = true },
    }),
  })
  return { p, ports, removed, added }
}

describe('a branch that another worktree holds', () => {
  it('is read from the words git refuses with', () => {
    assert.equal(otherWorktreeOf(taken), leftover)
    assert.equal(otherWorktreeOf(`fatal: 'x' is already checked out at '/w/a b'`), '/w/a b')
    assert.equal(otherWorktreeOf('disk full'), null)
  })

  it('is freed by removing a finished worktree of the team, and the start then goes through', () => {
    const w = world()
    const text = startTicket(config, w.ports, depsOf(w.p), 'app#42', false)
    assert.match(text, /^app-42: started/)
    assert.deepEqual(w.removed, [leftover])
    assert.equal(w.added.at(-1), join(worktrees, 'app-42'))
  })

  it('is left alone, and named with the command that removes it, when it holds changes or unpushed commits', () => {
    const w = world({ state: 'unfinished' })
    const text = startTicket(config, w.ports, depsOf(w.p), 'app#42', false)
    assert.match(text, /^app-42: not started: the branch ticket\/app-42 is checked out in the worktree .*app-9, which this start does not remove: it holds changes or commits that are not pushed\. When it is finished, remove it with: git -C .*app worktree remove .*app-9$/)
    assert.deepEqual(w.removed, [])
  })

  it('is left alone when a session of the team records it as running, or a window of that name is open, or the windows cannot be read', () => {
    for (const options of [{ recorded: [session()] }, { windows: ['home', 'app-9'] }, { windows: null }]) {
      const w = world(options)
      const text = startTicket(config, w.ports, depsOf(w.p), 'app#42', false)
      assert.match(text, /not started: the branch ticket\/app-42 is checked out in the worktree .*app-9, which this start does not remove: (the session app-9 works in it|a window app-9 is open|the windows of the team could not be read)/)
      assert.deepEqual(w.removed, [])
    }
  })

  it('is freed when the session that recorded the worktree is finished', () => {
    for (const ended of [{ isHandedOver: true }, { deadSince: '2026-12-06T00:00:00Z' }, { keptWorktreeSince: '2026-12-06T00:00:00Z' }]) {
      const w = world({ recorded: [session(ended)] })
      assert.match(startTicket(config, w.ports, depsOf(w.p), 'app#42', false), /^app-42: started/)
      assert.deepEqual(w.removed, [leftover])
    }
  })

  it('is left alone when it is not read, or when git refuses to remove it', () => {
    assert.match(startTicket(config, world({ state: null }).ports, depsOf(world().p), 'app#42', false), /it could not be read/)
    const w = world({ removeFails: true })
    assert.match(startTicket(config, w.ports, depsOf(w.p), 'app#42', false), /not started: .* git did not remove it \(contains modified files\)/)
  })

  it('is not removed when it lies outside the folder of the team\'s worktrees', () => {
    const facts = { other: join(dir, 'elsewhere', 'app-9'), worktrees, sessions: [], windows: [] }
    assert.match(whyKept(facts) ?? '', /not in the team's worktree folder/)
    assert.equal(whyKept({ ...facts, other: leftover }), null)
    assert.match(whyKept({ ...facts, other: join(worktrees, 'a', 'b') }) ?? '', /not in the team's worktree folder/)
    const ports = fakePorts()
    assert.match(freeBranch(ports, '/r', facts, 'app-42', 'ticket/app-42') ?? '', /remove it with: git -C \/r worktree remove .*elsewhere/)
  })

  it('does not hide another failure of the worktree', () => {
    const w = world()
    const failing = { ...w.ports, worktrees: { ...w.ports.worktrees, add: () => { throw new Error('disk full') } } }
    assert.match(startTicket(config, failing, depsOf(w.p), 'app#42', false), /not started: the worktree could not be made: disk full/)
  })
})
