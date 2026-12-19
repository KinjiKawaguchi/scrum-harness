import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { changedFrom } from './hook-files.ts'
import { realObjectsRun } from './real-objects.ts'
import { removeScratch } from './scratch.ts'
import { type Run, runOrThrow } from '../run.ts'
import { realProcesses, stopProcessesIn, type OsProcesses } from './stop-processes.ts'
import type { Worktrees } from '../../ports/index.ts'

/** Worktrees through `git`. A branch that exists is checked out as it is; a new one is made from the base (the remote's, when the clone has it). */
export function gitWorktrees(plainRun: Run, os: OsProcesses = realProcesses): Worktrees {
  const run = realObjectsRun(plainRun)
  const git = (cwd: string, ...args: readonly string[]) => run('git', ['-C', cwd, ...args])
  const has = (repoPath: string, ref: string): boolean => git(repoPath, 'rev-parse', '--verify', '--quiet', ref).status === 0
  return {
    add: ({ repoPath, dir, branch, base, startAt }) => {
      if (has(repoPath, `refs/heads/${branch}`)) {
        runOrThrow(run, 'git', ['-C', repoPath, 'worktree', 'add', dir, branch])
        return
      }
      if (startAt !== undefined) {
        runOrThrow(run, 'git', ['-C', repoPath, 'worktree', 'add', '-b', branch, dir, startAt])
        return
      }
      // The remote's base is the better start, and a clone that cannot be reached still has its own.
      git(repoPath, 'fetch', 'origin', base)
      const from = has(repoPath, `refs/remotes/origin/${base}`) ? `origin/${base}` : base
      runOrThrow(run, 'git', ['-C', repoPath, 'worktree', 'add', '-b', branch, dir, from])
    },
    remove: (repoPath, dir) => void runOrThrow(run, 'git', ['-C', repoPath, 'worktree', 'remove', dir]),
    removeMergedBranch: (repoPath, branch, mergedHead) => {
      const tip = git(repoPath, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)
      if (tip.status !== 0) return 'none'
      // Only a branch that ends where the merged head did holds nothing the merged pull request lacks; git refuses a branch that is checked out.
      return tip.stdout.trim() === mergedHead && git(repoPath, 'branch', '-D', branch).status === 0 ? 'removed' : 'kept'
    },
    stopProcessesIn: (dir) => stopProcessesIn(run, dir, os),
    changedFrom: (dir, baseCommit, names) => changedFrom(run, dir, baseCommit, names),
    fetchCommit: (repoPath, repo, commit) => {
      if (!/^[0-9a-f]{40}$/.test(commit) || !/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/.test(repo)) return false
      const has = (): boolean => git(repoPath, 'cat-file', '-e', `${commit}^{commit}`).status === 0
      return has() || (git(repoPath, 'fetch', '--no-tags', '--quiet', `https://github.com/${repo}.git`, commit).status === 0 && has())
    },
    removeScratch,
    removeLeftover: (dir) => {
      if (!existsSync(dir) || existsSync(join(dir, '.git'))) return false
      rmSync(dir, { recursive: true })
      return true
    },
    state: (dir) => {
      const changes = git(dir, 'status', '--porcelain')
      if (changes.status !== 0) return null
      if (changes.stdout.trim() !== '') return 'unfinished'
      const ahead = git(dir, 'rev-list', '--count', '@{upstream}..HEAD')
      // No upstream: the branch was never pushed, so what it holds is not kept anywhere else.
      return ahead.status === 0 && ahead.stdout.trim() === '0' ? 'clean' : 'unfinished'
    },
  }
}
