import { basename, dirname, resolve } from 'node:path'
import type { Ports } from '../ports/index.ts'
import type { TicketSession } from './sessions.ts'

/** The worktree git names when it refuses to check a branch out because another worktree has it (`... is already used by worktree at '<path>'`, or `... already checked out at '<path>'`). */
export function otherWorktreeOf(message: string): string | null {
  const found = /(?:already used by worktree|already checked out) at '([^']+)'/.exec(message)
  return found === null ? null : (found[1] as string)
}

/** What decides whether a worktree that holds the branch of a ticket is a finished one that may be removed. */
export type LeftoverFacts = {
  /** The worktree that holds the branch */
  readonly other: string
  /** The folder the team's worktrees are made in */
  readonly worktrees: string
  /** The ticket sessions of the team on record */
  readonly sessions: readonly TicketSession[]
  /** The names of the windows of the team's tmux session, or null when they cannot be read */
  readonly windows: readonly string[] | null
}

const isRunning = (session: TicketSession): boolean => session.deadSince === undefined && session.keptWorktreeSince === undefined && session.isHandedOver !== true

/** Why the worktree is not one to remove (what still lives there, or that nothing says it is the team's), or null when it is a finished one: nothing runs in it and the team made it. */
export function whyKept(facts: LeftoverFacts): string | null {
  const { other, worktrees, sessions, windows } = facts
  if (dirname(resolve(other)) !== resolve(worktrees)) return `it is not in the team's worktree folder (${worktrees})`
  const running = sessions.find((session) => resolve(session.worktree) === resolve(other) && isRunning(session))
  if (running !== undefined) return `the session ${running.name} works in it`
  if (windows === null) return 'the windows of the team could not be read, so it is not known whether a session works in it'
  if (windows.includes(basename(other))) return `a window ${basename(other)} is open`
  return null
}

/** What is told when the worktree that holds the branch is left in place: what it is, why it was kept, and the command that removes it once it is finished. */
export function leftoverRefusal(name: string, branch: string, other: string, repoPath: string, reason: string): string {
  return `${name}: not started: the branch ${branch} is checked out in the worktree ${other}, which this start does not remove: ${reason}. When it is finished, remove it with: git -C ${repoPath} worktree remove ${other}`
}

/**
 * Frees the branch of a ticket from another worktree that holds it: the worktree of an earlier session that finished and was left behind, under a name that is not the
 * ticket's. It is removed only when the team made it, nothing runs in it, and git finds nothing in it that is not pushed (`state` is `clean`; `git worktree remove`
 * itself refuses a worktree that holds changes). A stash of the worktree is kept by the clone, shared by every worktree, so removing the worktree does not lose it. A text is why it was not freed; null when it is gone.
 */
export function freeBranch(ports: Ports, repoPath: string, facts: LeftoverFacts, name: string, branch: string): string | null {
  const { other } = facts
  const kept = whyKept(facts)
  if (kept !== null) return leftoverRefusal(name, branch, other, repoPath, kept)
  const state = ports.worktrees.state(other)
  if (state !== 'clean') return leftoverRefusal(name, branch, other, repoPath, state === null ? 'it could not be read' : 'it holds changes or commits that are not pushed')
  try {
    ports.worktrees.remove(repoPath, other)
    return null
  } catch (error) {
    return leftoverRefusal(name, branch, other, repoPath, `git did not remove it (${(error instanceof Error ? error.message : String(error)).slice(0, 150)})`)
  }
}
