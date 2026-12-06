import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { gitWorktrees } from '../src/adapters/git/worktrees.ts'
import { realRun } from '../src/adapters/run.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { BranchRemoval, PullRequestRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { endTicketSessions } from '../src/tickets/refresh.ts'
import { readTicketSessions, saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-merged-branch-'))
const ticket = { worktrees: join(dir, 'tickets'), repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: [] }
const config = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch: { tmuxSession: 'team', defaults: {}, members: { Lead: { dir }, Alice: { dir } }, ticket } }) as Config
const record: TicketSession = { name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'ticket/app-1', base: 'main', worktree: join(dir, 'tickets', 'app-1'), startedAt: '2026-12-05T00:00:00.000Z', isHandedOver: true }

const merged: PullRequestRead = { number: 9, state: 'merged', labels: ['merge-ready'], checks: {}, headSha: 'f00dfeed' }

/** A refresh of a handed-over session whose window is gone, with the pull request as given and the branch removal answering `outcome`. */
function refresh(pr: PullRequestRead | 'none', outcome: BranchRemoval, worktree: 'clean' | null = 'clean') {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-merged-branch-state-')))
  saveTicketSessions(p.ticketSessions, [record])
  const asked: string[][] = []
  const ports = fakePorts({
    members: { windows: () => [], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
    tickets: { read: () => ({ title: 't', body: '', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }), pullRequestOf: () => pr },
    worktrees: { add: () => undefined, remove: () => undefined, state: () => worktree, removeLeftover: () => false, stopProcessesIn: () => [], removeMergedBranch: (_r: string, branch: string, head: string) => { asked.push([branch, head]); return outcome } },
  })
  const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [], machine: 'box' }
  return { lines: endTicketSessions(config, ports, deps), asked, records: () => readTicketSessions(p.ticketSessions) }
}

describe('the local branch of a session whose pull request merged', () => {
  it('is deleted at the refresh that forgets the session, when it ends where the merged head did', () => {
    const found = refresh(merged, 'removed')
    assert.deepEqual(found.asked, [['ticket/app-1', 'f00dfeed']])
    assert.match(found.lines[0] ?? '', /its worktree is removed; its branch ticket\/app-1 is deleted: it ends where the merged pull request did/)
    assert.deepEqual(found.records(), [])
  })

  it('is kept, and said so, when it is not where the merged pull request ended', () => {
    assert.match(refresh(merged, 'kept').lines[0] ?? '', /its branch ticket\/app-1 is kept: it is not where the merged pull request ended/)
  })

  it('is not mentioned when there was none', () => {
    const found = refresh(merged, 'none')
    assert.equal(found.lines[0]?.includes('branch'), false)
  })

  it('is left alone when the pull request is not merged, closed, or has no head the tracker named', () => {
    for (const pr of [{ ...merged, state: 'closed' as const }, { number: 9, state: 'merged' as const, labels: [], checks: {} }, 'none' as const]) {
      assert.deepEqual(refresh(pr, 'removed').asked, [], JSON.stringify(pr))
    }
  })

  it('is left alone while the worktree is kept with its record', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-merged-branch-state-')))
    saveTicketSessions(p.ticketSessions, [record])
    const asked: string[] = []
    const ports = fakePorts({
      members: { windows: () => [], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
      tickets: { read: () => ({ title: 't', body: '', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }), pullRequestOf: () => merged },
      worktrees: { add: () => undefined, remove: () => { throw new Error('busy') }, state: () => 'clean', removeLeftover: () => false, stopProcessesIn: () => [], removeMergedBranch: (_r: string, branch: string) => { asked.push(branch); return 'removed' } },
    })
    const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => NOW, sleep: () => undefined, signals: () => [], machine: 'box' }
    const lines = endTicketSessions(config, ports, deps)
    assert.deepEqual(asked, [])
    assert.match(lines[0] ?? '', /could not be removed: busy/)
    assert.equal(readTicketSessions(p.ticketSessions).length, 1)
  })
})

describe('a merged session branch, through git', () => {
  const work = mkdtempSync(join(tmpdir(), 'scrum-branch-git-'))
  const repo = join(work, 'app')
  const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
  const head = (branch: string) => git('rev-parse', branch).stdout.trim()
  const worktrees = gitWorktrees(realRun)
  const env = { ...process.env }

  it('is deleted only when it is at the merged head, and never when it is checked out', () => {
    process.env.GIT_CONFIG_GLOBAL = '/dev/null'
    process.env.GIT_CONFIG_SYSTEM = '/dev/null'
    try {
      spawnSync('git', ['init', '-q', '-b', 'main', repo])
      git('config', 'user.email', 'a@b.c')
      git('config', 'user.name', 't')
      writeFileSync(join(repo, 'a.txt'), '1')
      git('add', '.')
      git('commit', '-qm', 'one')
      git('branch', 'ticket/at-head')
      git('branch', 'ticket/ahead')
      git('switch', '-q', 'ticket/ahead')
      writeFileSync(join(repo, 'b.txt'), '2')
      git('add', '.')
      git('commit', '-qm', 'two')
      git('switch', '-q', 'main')
      const mergedHead = head('ticket/at-head')
      assert.equal(worktrees.removeMergedBranch(repo, 'ticket/ahead', mergedHead), 'kept')
      assert.equal(worktrees.removeMergedBranch(repo, 'ticket/missing', mergedHead), 'none')
      assert.equal(worktrees.removeMergedBranch(repo, 'main', head('main')), 'kept')
      assert.equal(git('rev-parse', '--verify', '--quiet', 'refs/heads/main').status, 0)
      assert.equal(worktrees.removeMergedBranch(repo, 'ticket/at-head', mergedHead), 'removed')
      assert.notEqual(git('rev-parse', '--verify', '--quiet', 'refs/heads/ticket/at-head').status, 0)
      assert.equal(git('rev-parse', '--verify', '--quiet', 'refs/heads/ticket/ahead').status, 0)
    } finally {
      for (const key of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM']) {
        if (env[key] === undefined) delete process.env[key]
        else process.env[key] = env[key]
      }
      rmSync(work, { recursive: true, force: true })
    }
  })
})
