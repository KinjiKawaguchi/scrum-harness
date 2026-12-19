import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitWorktrees } from '../src/adapters/git/worktrees.ts'
import { realRun, type Run } from '../src/adapters/run.ts'

const IDENTITY = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' }
const git = (cwd: string, ...args: readonly string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...IDENTITY } })

function clone(): { readonly root: string; readonly repo: string; readonly sha: string } {
  const root = mkdtempSync(join(tmpdir(), 'scrum-slow-disk-'))
  const repo = join(root, 'clone')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  return { root, repo, sha: git(repo, 'rev-parse', 'HEAD').trim() }
}

const isAdd = (args: readonly string[]): boolean => args.includes('worktree') && args.includes('add')

/** A disk that is too slow: the worktree is made in full, and then the call is reported as killed at its time limit (status null). */
const killedAfterWriting = (seen: { limit?: number }): Run => (command, args, timeoutMs, input, env) => {
  if (!isAdd(args)) return realRun(command, args, timeoutMs, input, env)
  if (timeoutMs !== undefined) seen.limit = timeoutMs
  realRun(command, args, timeoutMs, input, env)
  return { status: null, stdout: '', stderr: '' }
}

describe('making a worktree on a slow disk', () => {
  it('gives `git worktree add` minutes and not the default seconds', () => {
    const c = clone()
    const seen: { limit?: number } = {}
    const run: Run = (command, args, timeoutMs, input, env) => {
      if (isAdd(args)) seen.limit = timeoutMs
      return realRun(command, args, timeoutMs, input, env)
    }
    gitWorktrees(run).add({ repoPath: c.repo, dir: join(c.root, 'app-1'), branch: 'ticket/app-1', base: 'main', startAt: c.sha })
    assert.ok((seen.limit ?? 0) >= 10 * 60_000, `limit ${seen.limit}`)
    assert.equal(existsSync(join(c.root, 'app-1', 'a.txt')), true)
  })

  it('removes the folder, its record and the branch that a step it made left behind, and a second start then works', () => {
    const c = clone()
    const dir = join(c.root, 'app-1')
    const seen: { limit?: number } = {}
    assert.throws(() => gitWorktrees(killedAfterWriting(seen)).add({ repoPath: c.repo, dir, branch: 'ticket/app-1', base: 'main', startAt: c.sha }), /git worktree add failed \(not done in 15 minutes\)/)
    assert.equal(existsSync(dir), false, 'the folder is gone')
    assert.equal(git(c.repo, 'branch', '--list', 'ticket/app-1').trim(), '', 'the branch is gone')
    assert.equal(git(c.repo, 'worktree', 'list', '--porcelain').includes('app-1'), false, 'the record is gone')
    gitWorktrees(realRun).add({ repoPath: c.repo, dir, branch: 'ticket/app-1', base: 'main', startAt: c.sha })
    assert.equal(existsSync(join(dir, 'a.txt')), true)
  })

  it('leaves a branch that was there before, and a folder that was there before, as they were', () => {
    const c = clone()
    git(c.repo, 'branch', 'ticket/app-2', c.sha)
    const dir = join(c.root, 'app-2')
    mkdirSync(dir)
    writeFileSync(join(dir, 'mine.txt'), 'kept')
    assert.throws(() => gitWorktrees(killedAfterWriting({})).add({ repoPath: c.repo, dir, branch: 'ticket/app-2', base: 'main', startAt: c.sha }), /failed/)
    assert.equal(git(c.repo, 'branch', '--list', 'ticket/app-2').trim().endsWith('ticket/app-2'), true, 'the branch stays')
    assert.equal(existsSync(join(dir, 'mine.txt')), true, 'the folder stays')
  })

  it('does not take away the worktree and the work of a start of the same ticket that finished first: a refusal because it is there made nothing of its own', () => {
    const c = clone()
    const dir = join(c.root, 'app-4')
    // The second start looked, found nothing, and then the first start made the worktree and its session began to work in it.
    let isFirstDone = false
    const run: Run = (command, args, timeoutMs, input, env) => {
      if (!isFirstDone && args.includes('rev-parse') && args.includes('refs/heads/ticket/app-4')) {
        isFirstDone = true
        gitWorktrees(realRun).add({ repoPath: c.repo, dir, branch: 'ticket/app-4', base: 'main', startAt: c.sha })
        writeFileSync(join(dir, 'work.txt'), 'not committed yet')
        return { status: 1, stdout: '', stderr: '' }
      }
      return realRun(command, args, timeoutMs, input, env)
    }
    assert.throws(() => gitWorktrees(run).add({ repoPath: c.repo, dir, branch: 'ticket/app-4', base: 'main', startAt: c.sha }), /already/)
    assert.equal(existsSync(join(dir, 'work.txt')), true, 'the work of the first start stays')
    assert.equal(git(c.repo, 'branch', '--list', 'ticket/app-4').trim().endsWith('ticket/app-4'), true, 'its branch stays')
    assert.equal(git(c.repo, 'worktree', 'list', '--porcelain').includes('app-4'), true, 'its record stays')
  })

  it('gives `git worktree remove` minutes too, and says when it was cut off', () => {
    const c = clone()
    const dir = join(c.root, 'app-5')
    gitWorktrees(realRun).add({ repoPath: c.repo, dir, branch: 'ticket/app-5', base: 'main', startAt: c.sha })
    const limits: (number | undefined)[] = []
    const cutOff: Run = (command, args, timeoutMs, input, env) => {
      if (args.includes('worktree') && args.includes('remove')) {
        limits.push(timeoutMs)
        return { status: null, stdout: '', stderr: '' }
      }
      return realRun(command, args, timeoutMs, input, env)
    }
    assert.throws(() => gitWorktrees(cutOff).remove(c.repo, dir), /git worktree remove failed \(not done in 15 minutes\)/)
    assert.deepEqual(limits.map((limit) => (limit ?? 0) >= 10 * 60_000), [true])
  })

  it('also gives the fetch of the commit and of the base minutes', () => {
    const limits: (number | undefined)[] = []
    const run: Run = (_command, args, timeoutMs) => {
      if (args.includes('fetch')) limits.push(timeoutMs)
      return { status: args.includes('cat-file') || args.includes('refs/heads/ticket/app-3') ? 1 : 0, stdout: `${'f'.repeat(40)}\n`, stderr: '' }
    }
    gitWorktrees(run).fetchCommit('/clone', 'acme/app', 'a'.repeat(40))
    gitWorktrees(run).add({ repoPath: '/clone', dir: '/w/app-3', branch: 'ticket/app-3', base: 'main', repo: 'acme/app' })
    assert.equal(limits.length >= 2, true)
    assert.equal(limits.every((limit) => (limit ?? 0) >= 10 * 60_000), true)
  })
})
