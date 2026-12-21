import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Exec } from '../src/adapters/github/board-writer.ts'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { teamCommand } from '../src/cli-commands.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { dispatchStep } from '../src/dispatch/run.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import type { LaunchPlan, PullRequestRead, TicketRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { writeHeartbeat } from '../src/team/heartbeat.ts'
import { endTicketSessions } from '../src/tickets/refresh.ts'
import { readTicketSessions } from '../src/tickets/sessions.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { startTicket } from '../src/tickets/start.ts'
import { dispatchPorts, fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-lifecycle-work-'))
const worktrees = join(dir, 'tickets')
const ticket = { worktrees, repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'] }
const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket }
const config = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch, dispatch: { enabled: true, baseBranch: 'develop', skipLabels: [], utcOffset: '+09:00', notes: [] } }) as Config
const open: TicketRead = { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }
const merged: PullRequestRead = { number: 9, state: 'merged', labels: [], checks: {} }

/** No pull request until the session has started, and the merged one after: the pull request the session itself made. */
function mergedLater(): { readonly read: () => PullRequestRead | 'none'; readonly merge: () => void } {
  let isMerged = false
  return { read: () => (isMerged ? merged : 'none'), merge: () => void (isMerged = true) }
}

/** A host with one window per started session, a worktree that exists once added, and the ticket and pull request the test sets. */
function host(pullRequest: PullRequestRead | 'none' | (() => PullRequestRead | 'none'), holdsMember?: () => boolean | null) {
  const windows = new Set<string>(['home'])
  const made = new Set<string>()
  const stopped: string[] = []
  const removed: string[] = []
  const ports = fakePorts({
    launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
    members: {
      windows: () => [...windows],
      start: (_session: string, plan: LaunchPlan) => void windows.add(plan.name),
      stop: (_session: string, name: string, how: 'graceful' | 'kill') => { stopped.push(name); if (how === 'kill') windows.delete(name) },
      ...(holdsMember === undefined ? {} : { holdsMember }),
      screen: () => null,
      say: () => undefined,
      press: () => undefined,
    },
    tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => open, pullRequestOf: () => (typeof pullRequest === 'function' ? pullRequest() : pullRequest) },
    worktrees: fakeWorktrees({ add: (request) => { mkdirSync(request.dir, { recursive: true }); made.add(request.dir) }, remove: (_repo: string, path: string) => void removed.push(path), state: (path) => (made.has(path) ? 'clean' : null) }),
  })
  return { ports, windows, stopped, removed }
}

function depsOf(p: ReturnType<typeof paths>): TicketDeps {
  let time = NOW.getTime()
  const signal = { sessionId: 'app-42', name: 'app-42', state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 86_400_000).toISOString(), isAlive: true, nameSince: null }
  return { machine: 'box', startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: (milliseconds) => void (time += milliseconds), signals: () => [signal] }
}

describe('a ticket session from its start to its end', () => {
  it('is started from an issue, and ended when the issue\'s pull request is merged: asked to exit, then its worktree and record removed once its window is gone', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-lifecycle-state-')))
    const later = mergedLater()
    const world = host(later.read)
    assert.match(startTicket(config, world.ports, depsOf(p), 'app#42', false), /^app-42: started/)
    assert.ok(world.windows.has('app-42'))
    assert.deepEqual(readTicketSessions(p.ticketSessions).map((one) => one.name), ['app-42'])
    later.merge()

    assert.match(endTicketSessions(config, world.ports, depsOf(p))[0] ?? '', /app-42: app#42 is over \(merged\); the session is asked to exit/)
    assert.deepEqual(world.stopped, ['app-42'])
    assert.equal(readTicketSessions(p.ticketSessions).length, 1)

    world.windows.delete('app-42')
    assert.match(endTicketSessions(config, world.ports, depsOf(p))[0] ?? '', /the session has ended; its worktree is removed/)
    assert.deepEqual(world.removed, [join(worktrees, 'app-42')])
    assert.deepEqual(readTicketSessions(p.ticketSessions), [])
  })
})

describe('a ticket session that ended on its own', () => {
  const handedOver: PullRequestRead = { number: 9, state: 'open', labels: ['merge-ready'], checks: { 'pr-result': 'success' } }

  it('has its window closed when only a sidebar is left in it, and is forgotten with its worktree once the pull request is merged', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-lifecycle-state-')))
    let pullRequest: PullRequestRead = handedOver
    const world = host(() => pullRequest, () => false)
    assert.match(startTicket(config, world.ports, depsOf(p), 'app#42', false), /^app-42: started/)

    assert.match(endTicketSessions(config, world.ports, depsOf(p))[0] ?? '', /app-42: app#42 is over \(handed over\); its window held no session and is closed/)
    assert.equal(world.windows.has('app-42'), false)
    assert.equal(readTicketSessions(p.ticketSessions)[0]?.isHandedOver, true)
    assert.deepEqual(world.removed, [])

    pullRequest = merged
    assert.match(endTicketSessions(config, world.ports, depsOf(p))[0] ?? '', /the session has ended; its worktree is removed/)
    assert.deepEqual(world.removed, [join(worktrees, 'app-42')])
    assert.deepEqual(readTicketSessions(p.ticketSessions), [])
  })

  it('can be started again under the same name once its window was closed', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-lifecycle-state-')))
    let pullRequest: PullRequestRead = handedOver
    const world = host(() => pullRequest, () => false)
    startTicket(config, world.ports, depsOf(p), 'app#42', false)
    endTicketSessions(config, world.ports, depsOf(p))
    assert.equal(world.windows.has('app-42'), false)
    pullRequest = { ...handedOver, labels: [] }
    assert.match(endTicketSessions(config, world.ports, depsOf(p)).join('\n'), /was given back by the merge daemon\napp-42: started/)
    assert.equal(world.windows.has('app-42'), true)
  })

  it('is asked to exit, and its window kept, while the window still holds the session or the host cannot tell', () => {
    for (const holds of [() => true, () => null, undefined]) {
      const p = paths(mkdtempSync(join(tmpdir(), 'scrum-lifecycle-state-')))
      const later = mergedLater()
      const world = host(later.read, holds)
      startTicket(config, world.ports, depsOf(p), 'app#42', false)
      later.merge()
      assert.match(endTicketSessions(config, world.ports, depsOf(p))[0] ?? '', /the session is asked to exit/)
    }
  })
})

describe('a ticket session beside the standing members', () => {
  const started = () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-lifecycle-state-')))
    const world = host('none')
    startTicket(config, world.ports, depsOf(p), 'app#42', false)
    return { p, world }
  }

  it('is handed no work by the dispatch, whatever is ready and however long it idles, and is no idle finding', () => {
    const { p, world } = started()
    writeHeartbeat(p, { sessionId: 'session-app-42', name: 'app-42', pid: null }, 'idle', new Date(NOW.getTime() - 120 * 60_000))
    saveSnapshot(p, snapshot([issue(11, { status: 'Next' }), issue(12, { status: 'Next' })]))
    const calls: string[] = []
    const exec: Exec = (script) => void calls.push(script)
    assert.equal(dispatchStep(p, config, 'app-42', NOW, dispatchPorts(config, exec)), null)
    assert.deepEqual(calls, [])
    // The same idle span and the same ready work do hand a standing member its next issue, so the silence above is the dispatch's choice and not an empty board.
    writeHeartbeat(p, { sessionId: 'session-Alice', name: 'Alice', pid: null }, 'idle', new Date(NOW.getTime() - 120 * 60_000))
    assert.match(dispatchStep(p, config, 'Alice', NOW, dispatchPorts(config, exec))?.message ?? '', /handed the next work to Alice/)
    const findings = lintAll(loadContext(p, config, NOW, world.ports.sessions)).active.filter((finding) => finding.subject === 'app-42')
    assert.deepEqual(findings, [])
  })

  it('is listed by `scrum team` apart from the members, with its ticket', () => {
    const { p, world } = started()
    const lines = teamCommand(p, config, world.ports.sessions).split('\n')
    const heading = lines.indexOf('Ticket sessions:')
    assert.ok(heading > 0)
    assert.ok(lines.slice(0, heading).every((line) => !line.startsWith('app-42')))
    assert.match(lines.slice(heading + 1).join('\n'), /app-42.*app#42/)
  })
})
