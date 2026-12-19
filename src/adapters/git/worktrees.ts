import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { changedFrom } from './hook-files.ts'
import { hardenedRun, programsInConfig } from './hardened.ts'
import { removeScratch } from './scratch.ts'
import { type Run, runOrThrow } from '../run.ts'
import { realProcesses, stopProcessesIn, type OsProcesses } from './stop-processes.ts'
import type { Worktrees } from '../../ports/index.ts'

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/

/**
 * Worktrees through `git`, every call hardened against what a session planted in the clone's `.git` (hardened.ts), and none made over a clone whose configuration
 * runs a program. A branch that exists is checked out as it is; a new one is made from the commit it is given, else from the remote's copy of the base, which is
 * fetched by the repository's own address when the repository is named, never from a remote of the clone's configuration.
 */
export function gitWorktrees(plainRun: Run, os: OsProcesses = realProcesses): Worktrees {
  const run = hardenedRun(plainRun)
  const git = (cwd: string, ...args: readonly string[]) => run('git', ['-C', cwd, ...args])
  const has = (repoPath: string, ref: string): boolean => git(repoPath, 'rev-parse', '--verify', '--quiet', ref).status === 0
  /** Why no git is run in the clone at `dir`, or null. */
  const refusal = (dir: string): string | null => {
    const found = programsInConfig(run, dir)
    return found === null ? null : `the git configuration of the clone has ${found.join(', ')}, which run a program or retarget a remote: the harness runs no git over it until a person looks`
  }
  const guarded = <T>(dir: string, otherwise: T, then: () => T): T => (refusal(dir) === null ? then() : otherwise)
  /** The commit the repository's own address gives for `ref`, fetched without a remote of the clone; null when it cannot be. */
  const fetchedTip = (repoPath: string, repo: string | undefined, ref: string): string | null => {
    if (repo === undefined || !REPO_NAME.test(repo)) return null
    if (git(repoPath, 'fetch', '--no-tags', '--quiet', `https://github.com/${repo}.git`, ref).status !== 0) return null
    const tip = git(repoPath, 'rev-parse', '--verify', '--quiet', 'FETCH_HEAD^{commit}')
    return tip.status === 0 && /^[0-9a-f]{40}$/.test(tip.stdout.trim()) ? tip.stdout.trim() : null
  }
  return {
    add: ({ repoPath, dir, branch, base, startAt, repo }) => {
      const why = refusal(repoPath)
      if (why !== null) throw new Error(why)
      if (has(repoPath, `refs/heads/${branch}`)) {
        runOrThrow(run, 'git', ['-C', repoPath, 'worktree', 'add', dir, branch])
        return
      }
      if (startAt !== undefined) {
        runOrThrow(run, 'git', ['-C', repoPath, 'worktree', 'add', '-b', branch, dir, startAt])
        return
      }
      // The repository's own copy of the base is the better start, and a clone that cannot reach it still has its own.
      const fetched = fetchedTip(repoPath, repo, base)
      const from = fetched ?? (has(repoPath, `refs/remotes/origin/${base}`) ? `origin/${base}` : base)
      runOrThrow(run, 'git', ['-C', repoPath, 'worktree', 'add', '-b', branch, dir, from])
    },
    remove: (repoPath, dir) => {
      const why = refusal(repoPath)
      if (why !== null) throw new Error(why)
      runOrThrow(run, 'git', ['-C', repoPath, 'worktree', 'remove', dir])
    },
    removeMergedBranch: (repoPath, branch, mergedHead) =>
      guarded(repoPath, 'kept' as const, () => {
        const tip = git(repoPath, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)
        if (tip.status !== 0) return 'none'
        // Only a branch that ends where the merged head did holds nothing the merged pull request lacks; git refuses a branch that is checked out.
        return tip.stdout.trim() === mergedHead && git(repoPath, 'branch', '-D', branch).status === 0 ? 'removed' : 'kept'
      }),
    stopProcessesIn: (dir) => stopProcessesIn(run, dir, os),
    changedFrom: (dir, baseCommit, names) => guarded(dir, null, () => changedFrom(run, dir, baseCommit, names)),
    fetchCommit: (repoPath, repo, commit) => {
      if (!/^[0-9a-f]{40}$/.test(commit) || !REPO_NAME.test(repo)) return false
      return guarded(repoPath, false, () => {
        const isThere = (): boolean => git(repoPath, 'cat-file', '-e', `${commit}^{commit}`).status === 0
        return isThere() || (git(repoPath, 'fetch', '--no-tags', '--quiet', `https://github.com/${repo}.git`, commit).status === 0 && isThere())
      })
    },
    removeScratch,
    removeLeftover: (dir) => {
      if (!existsSync(dir) || existsSync(join(dir, '.git'))) return false
      rmSync(dir, { recursive: true })
      return true
    },
    state: (dir) => {
      // Not a worktree at all is null; a clone that will not be read is `unfinished`, so that nothing is taken for gone and no work is touched.
      if (git(dir, 'rev-parse', '--git-dir').status !== 0) return null
      if (refusal(dir) !== null) return 'unfinished'
      const changes = git(dir, 'status', '--porcelain')
      if (changes.status !== 0) return null
      if (changes.stdout.trim() !== '') return 'unfinished'
      const ahead = git(dir, 'rev-list', '--count', '@{upstream}..HEAD')
      // No upstream: the branch was never pushed, so what it holds is not kept anywhere else.
      return ahead.status === 0 && ahead.stdout.trim() === '0' ? 'clean' : 'unfinished'
    },
  }
}
