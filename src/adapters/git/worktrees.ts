import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { changedFrom } from './hook-files.ts'
import { hardenedRun, programsInConfig } from './hardened.ts'
import { removeScratch } from './scratch.ts'
import { type Run, runOrThrow } from '../run.ts'
import { realProcesses, stopProcessesIn, type OsProcesses } from './stop-processes.ts'
import type { Worktrees } from '../../ports/index.ts'

/** How long a step that writes a whole tree or reads a whole repository may take: a network disk at its limit needs minutes where a local one needs seconds. */
const SLOW_DISK_MS = 15 * 60_000

/** Whether git refused the add because the folder, the branch or the worktree is there: another start made it, and nothing of this call's was written. */
const isRefusedAsThere = (error: unknown): boolean => /already exists|already checked out|already used by worktree|already registered/i.test(error instanceof Error ? error.message : String(error))

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/

/**
 * Worktrees through `git`, every call hardened against what a session planted in the clone's `.git` (hardened.ts), and none made over a clone whose configuration
 * runs a program. A branch that exists is checked out as it is; a new one is made from the commit it is given, else from the remote's copy of the base, which is
 * fetched by the repository's own address when the repository is named, never from a remote of the clone's configuration.
 */
export function gitWorktrees(plainRun: Run, os: OsProcesses = realProcesses, isRunAsUser = false): Worktrees {
  const run = hardenedRun(plainRun)
  /**
   * Removes a folder tree. When the programs run as a team's operating-system user, the tree is that user's and the harness's own user may not write in it,
   * so the removal is a program run as that user and not a call of this process.
   */
  const removeTree = (dir: string): void => {
    if (!isRunAsUser) return rmSync(dir, { recursive: true, force: true })
    const done = plainRun('rm', ['-rf', '--', dir], SLOW_DISK_MS)
    if (done.status !== 0) throw new Error(`rm failed${done.status === null ? ` (not done in ${SLOW_DISK_MS / 60_000} minutes)` : ''}: ${(done.stderr || done.stdout).trim().slice(0, 300)}`)
  }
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
    if (run('git', ['-C', repoPath, 'fetch', '--no-tags', '--quiet', `https://github.com/${repo}.git`, ref], SLOW_DISK_MS).status !== 0) return null
    const tip = git(repoPath, 'rev-parse', '--verify', '--quiet', 'FETCH_HEAD^{commit}')
    return tip.status === 0 && /^[0-9a-f]{40}$/.test(tip.stdout.trim()) ? tip.stdout.trim() : null
  }
  /** `git worktree add` with the time a slow disk needs: it writes every file of the tree. */
  const addWorktree = (repoPath: string, args: readonly string[]): void => {
    const result = run('git', ['-C', repoPath, 'worktree', 'add', ...args], SLOW_DISK_MS)
    if (result.status !== 0) throw new Error(`git worktree add failed${result.status === null ? ` (not done in ${SLOW_DISK_MS / 60_000} minutes)` : ''}: ${(result.stderr || result.stdout).trim().slice(0, 300)}`)
  }
  /**
   * What a failed `add` leaves behind that it made itself: the folder, its record in the clone, and the branch. What was there before is not touched, and
   * neither is a worktree that git reports as made by someone else meanwhile (`isRefusedAsThere`): such a refusal made nothing of this call's.
   */
  const cleanUp = (repoPath: string, dir: string, branch: string, wasDirThere: boolean, wasBranchThere: boolean, error: unknown): void => {
    if (isRefusedAsThere(error)) return
    if (!wasDirThere && existsSync(dir)) removeTree(dir)
    git(repoPath, 'worktree', 'prune')
    if (!wasBranchThere && has(repoPath, `refs/heads/${branch}`)) git(repoPath, 'branch', '-D', branch)
  }
  return {
    add: ({ repoPath, dir, branch, base, startAt, repo }) => {
      const why = refusal(repoPath)
      if (why !== null) throw new Error(why)
      const wasDirThere = existsSync(dir)
      const wasBranchThere = has(repoPath, `refs/heads/${branch}`)
      try {
        if (wasBranchThere) return addWorktree(repoPath, [dir, branch])
        if (startAt !== undefined) return addWorktree(repoPath, ['-b', branch, dir, startAt])
        // The repository's own copy of the base is the better start, and a clone that cannot reach it still has its own.
        const fetched = fetchedTip(repoPath, repo, base)
        const from = fetched ?? (has(repoPath, `refs/remotes/origin/${base}`) ? `origin/${base}` : base)
        addWorktree(repoPath, ['-b', branch, dir, from])
      } catch (error) {
        cleanUp(repoPath, dir, branch, wasDirThere, wasBranchThere, error)
        throw error
      }
    },
    remove: (repoPath, dir) => {
      const why = refusal(repoPath)
      if (why !== null) throw new Error(why)
      const result = run('git', ['-C', repoPath, 'worktree', 'remove', dir], SLOW_DISK_MS)
      if (result.status !== 0) throw new Error(`git worktree remove failed${result.status === null ? ` (not done in ${SLOW_DISK_MS / 60_000} minutes)` : ''}: ${(result.stderr || result.stdout).trim().slice(0, 300)}`)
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
        return isThere() || (run('git', ['-C', repoPath, 'fetch', '--no-tags', '--quiet', `https://github.com/${repo}.git`, commit], SLOW_DISK_MS).status === 0 && isThere())
      })
    },
    removeScratch: (path) => removeScratch(path, removeTree),
    removeLeftover: (dir) => {
      if (!existsSync(dir) || existsSync(join(dir, '.git'))) return false
      removeTree(dir)
      return true
    },
    headCommittedAt: (dir) => {
      if (refusal(dir) !== null) return null
      // With log.showSignature on, git would check the signature of a signed commit with a program and print what it says before the time.
      const done = git(dir, 'log', '-1', '--no-show-signature', '--format=%cI', 'HEAD')
      const time = Date.parse(done.stdout.trim())
      return done.status === 0 && !Number.isNaN(time) ? new Date(time).toISOString() : null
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
