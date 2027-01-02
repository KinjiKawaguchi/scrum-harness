import { isAbsolute, relative, resolve } from 'node:path'
import { expandHome } from '../paths.ts'
import type { Config } from '../config.ts'
import type { Ports, PullRequestRead, StoppedProcess, TicketRead } from '../ports/index.ts'
import { daemonWords } from './daemon-words.ts'
import { endReason, type EndReason, type HandoffRule, type PullRequestState, type TicketId } from './end.ts'
import { noteCommit } from './idle.ts'
import { launchSession, type TicketDeps } from './launch.ts'
import { watchPrompt } from './prompt-wait.ts'
import { scratchFolders } from './build-config.ts'
import { labelOf } from './ref.ts'
import { revive, type ReviveBudget } from './revive.ts'
import { writeSessionRepos } from './repo-names.ts'
import { resolveTicket, type Resolved } from './resolve.ts'
import { readTicketSessions, withoutSession, withSession, type TicketSession, updateTicketSessions } from './sessions.ts'
import { dropAbandoned } from '../view/starting.ts'

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 200)

/** What an end looks at: the team's ticket section, and what the tracker says of the session's ticket and pull request. */
type Reading = { readonly read: TicketRead; readonly pr: PullRequestRead | 'none' }

const stateOf = (pr: PullRequestRead | 'none'): PullRequestState | null => (pr === 'none' ? null : { state: pr.state, labels: pr.labels, checks: pr.checks, ...(pr.body === undefined ? {} : { body: pr.body }) })

/** What the tracker says of a session's ticket and pull request, or null when either cannot be read (which is not an end). */
function readingOf(ports: Ports, found: Resolved, session: TicketSession): Reading | null {
  const read = ports.tickets.read(found.repo, session.ticket.number)
  const pr = ports.tickets.pullRequestOf(found.repo, session.branch)
  return read === null || pr === null ? null : { read, pr }
}

const reasonOf = (reading: Reading, ticket: TicketId, rule: HandoffRule | null): EndReason | null =>
  endReason({ isTicketOpen: reading.read.isOpen, pr: stateOf(reading.pr), ticket }, rule ?? { handoffLabel: '', requiredChecks: [] })

/**
 * A session that is going: ended when its ticket or pull request says so. It is asked to exit, and the record marks a hand-over, so that the pull request is
 * taken back if the daemon gives it back. A hand-over that was undone while the session was still going leaves it going.
 */
function endRunning(config: Config, ports: Ports, deps: TicketDeps, budget: ReviveBudget, session: TicketSession, found: Resolved, path: string, rule: HandoffRule | null): string | null {
  const reading = readingOf(ports, found, session)
  if (reading === null) return null
  const reason = reasonOf(reading, { repo: found.repo, number: session.ticket.number }, rule)
  if (reason === null) {
    if (session.isHandedOver === true) updateTicketSessions(path, (sessions) => withSession(sessions, { ...session, isHandedOver: false }))
    return watchRunning(config, ports, deps, budget, session, found, reading, path)
  }
  const session_ = config.launch?.tmuxSession ?? ''
  // The session ended on its own and only a sidebar or a shell is left in the window: nothing can be asked to exit, so the window is closed.
  const isEmpty = ports.members.holdsMember?.(session_, session.name) === false
  try {
    ports.members.stop(session_, session.name, isEmpty ? 'kill' : 'graceful')
  } catch (error) {
    return `${session.name}: ${labelOf(session.ticket)} is over (${reason}) but ${isEmpty ? 'its window could not be closed' : 'the session could not be asked to exit'}: ${message(error)}`
  }
  if (reason === 'handed over') updateTicketSessions(path, (sessions) => withSession(sessions, { ...session, isHandedOver: true }))
  return `${session.name}: ${labelOf(session.ticket)} is over (${reason}); ${isEmpty ? 'its window held no session and is closed' : 'the session is asked to exit'}`
}

const withoutDead = ({ deadSince: _since, deadReason: _reason, ...rest }: TicketSession): TicketSession => rest

/**
 * A session whose ticket goes on, with its window there: a window that holds only a shell is closed and the session started again; a window that holds the
 * session is left alone, except that a question it shows and does not answer is dealt with (see prompt-wait.ts). A session that was marked stopped and is
 * running again loses the mark.
 */
function watchRunning(config: Config, ports: Ports, deps: TicketDeps, budget: ReviveBudget, session: TicketSession, found: Resolved, reading: Reading, path: string): string | null {
  const tmux = config.launch?.tmuxSession ?? ''
  if (ports.members.holdsMember?.(tmux, session.name) === false) {
    try {
      ports.members.stop(tmux, session.name, 'kill')
    } catch (error) {
      return `${session.name}: ${labelOf(session.ticket)} holds only a shell, and its window could not be closed: ${message(error)}`
    }
    return revive(config, ports, deps, session, found, reading.read, budget)
  }
  if (session.deadSince !== undefined) updateTicketSessions(path, (sessions) => withSession(sessions, withoutDead(session)))
  noteCommit(ports, session, path)
  const current = readTicketSessions(path).find((one) => one.name === session.name) ?? session
  return watchPrompt(config, ports, current, path, deps.now(), deps.machine)
}

/** Whether `dir` is a folder below `root` (never `root` itself), as paths are written. */
export function isBelow(root: string, dir: string): boolean {
  const way = relative(resolve(root), resolve(dir))
  return way !== '' && !way.startsWith('..') && !isAbsolute(way)
}

/** What was stopped in the folder of an ended session, as a clause for the line told: empty when nothing was. */
const stoppedClause = (stopped: readonly StoppedProcess[]): string =>
  stopped.length === 0 ? '' : `; stopped what still ran in it: ${stopped.map((one) => `${one.name} (pid ${one.pid})`).join(', ')}`

/**
 * The worktree of a session that is over: removed when it holds nothing that would be lost, else kept and named. The record goes with it unless `keepRecord`.
 * What still runs in its folder is stopped first (it would hold the files), and told.
 */
function clearWorktree(ports: Ports, deps: TicketDeps, repoPath: string, session: TicketSession, path: string, keepRecord: boolean, root: string, scratch: readonly string[] | undefined): string | null {
  const state = ports.worktrees.state(session.worktree)
  if (state === 'unfinished') return keepUnfinished(deps, session, path)
  // The folder is the one the harness made for the session, so what runs in it and what is left in it after the worktree went are the harness's to clear.
  const isOurs = isBelow(root, session.worktree)
  const told = stoppedClause(isOurs ? ports.worktrees.stopProcessesIn(session.worktree) : [])
  let hasClearedLeftover = false
  try {
    if (state === 'clean') ports.worktrees.remove(repoPath, session.worktree)
    hasClearedLeftover = isOurs && ports.worktrees.removeLeftover(session.worktree)
  } catch (error) {
    return `${session.name}: the worktree ${session.worktree} could not be removed: ${message(error)}${told}`
  }
  // What the session's builds left (`launch.ticket.scratch`) goes with its worktree: a build cache is large and of no use once the session is over.
  const cleared = scratchFolders(scratch, session.name).flatMap((folder) => ports.worktrees.removeScratch(expandHome(folder)))
  const cache = cleared.length === 0 ? '' : `; removed ${cleared.length} build folder${cleared.length === 1 ? '' : 's'} of it`
  if (keepRecord) {
    if (session.keptWorktreeSince !== undefined) updateTicketSessions(path, (sessions) => withSession(sessions, withoutKept(session)))
    return told === '' && cache === '' ? null : `${session.name}: its worktree is removed${told}${cache}`
  }
  updateTicketSessions(path, (sessions) => withoutSession(sessions, session.name))
  const gone = state === 'clean' ? 'its worktree is removed' : hasClearedLeftover ? 'what its worktree left behind is removed' : 'its worktree is already gone'
  return `${session.name}: the session has ended; ${gone}${told}${cache}`
}

const rootOf = (config: Config): string => config.launch?.ticket?.worktrees ?? ''

/** The worktree of an ended session holds work that is not committed and pushed: it is kept, with the record, and the finding M-TICKET-WORKTREE stands. Told once, when it is first found. */
function keepUnfinished(deps: TicketDeps, session: TicketSession, path: string): string | null {
  if (session.keptWorktreeSince !== undefined) return null
  updateTicketSessions(path, (sessions) => withSession(sessions, { ...session, keptWorktreeSince: deps.now().toISOString() }))
  return `${session.name}: the session has ended, and ${session.worktree} holds work that is not committed and pushed: it is kept`
}

const withoutKept = ({ keptWorktreeSince: _kept, ...rest }: TicketSession): TicketSession => rest

/**
 * The local branch of a session whose pull request merged, once its worktree and record are gone: deleted when it ends where the merged head did (what it holds is
 * in the merged pull request), kept and said so when it holds more. The line to tell, or null when there is nothing to tell.
 */
function dropMergedBranch(ports: Ports, found: Resolved, session: TicketSession, path: string, reading: Reading): string | null {
  if (reading.pr === 'none' || reading.pr.state !== 'merged' || reading.pr.headSha === undefined) return null
  // The worktree has not gone while the record stands, and git does not delete a branch that is checked out.
  if (readTicketSessions(path).some((one) => one.name === session.name)) return null
  const outcome = ports.worktrees.removeMergedBranch(found.repoPath, session.branch, reading.pr.headSha)
  if (outcome === 'removed') return `its branch ${session.branch} is deleted: it ends where the merged pull request did`
  return outcome === 'kept' ? `its branch ${session.branch} is kept: it is not where the merged pull request ended` : null
}

/**
 * A session that was handed over and whose window is gone: forgotten once its pull request is merged or closed or its ticket is closed; started again, on
 * the branch as it is and with the daemon's words, when the pull request is open and the daemon took the label off; otherwise it waits (its worktree is
 * removed while it does, since the daemon works on the branch).
 */
function followHandOver(config: Config, ports: Ports, deps: TicketDeps, session: TicketSession, found: Resolved, path: string, rule: HandoffRule | null): string | null {
  const reading = readingOf(ports, found, session)
  if (reading === null) return null
  const reason = reasonOf(reading, { repo: found.repo, number: session.ticket.number }, rule)
  if (reason === 'merged' || reason === 'closed' || reason === 'ticket closed') {
    const line = clearWorktree(ports, deps, found.repoPath, session, path, false, rootOf(config), config.launch?.ticket?.scratch)
    const branchLine = reason === 'merged' ? dropMergedBranch(ports, found, session, path, reading) : null
    return branchLine === null ? line : `${line ?? `${session.name}: the session has ended`}; ${branchLine}`
  }
  if (rule !== null && reading.pr !== 'none' && reading.pr.state === 'open' && !reading.pr.labels.includes(rule.handoffLabel)) return restart(config, ports, deps, session, found, reading, path)
  return clearWorktree(ports, deps, found.repoPath, session, path, true, rootOf(config), config.launch?.ticket?.scratch)
}

/** Starts a handed-over session again, for the pull request the daemon gave back; held back while the most sessions run. */
function restart(config: Config, ports: Ports, deps: TicketDeps, session: TicketSession, found: Resolved, reading: Reading, path: string): string | null {
  const ticket = config.launch?.ticket
  if (ticket === undefined) return null
  const running = readTicketSessions(path).filter((one) => one.isHandedOver !== true).length
  if (running >= ticket.maxSessions) return `${session.name}: ${labelOf(session.ticket)} was given back by the merge daemon, and waits for a free session (${running} run, launch.ticket.maxSessions is ${ticket.maxSessions})`
  const words = reading.pr === 'none' ? undefined : daemonWords(reading.pr.comments ?? [], ticket.daemonLogins, ticket.daemonStart)
  const text = launchSession(config, ports, deps, { found, branch: session.branch, read: reading.read, base: session.base, from: session.branch, returned: words === undefined ? {} : { words }, ...(session.member === undefined ? {} : { member: session.member }), isDryRun: false })
  return `${session.name}: ${labelOf(session.ticket)} was given back by the merge daemon\n${text}`
}

/** One session at a refresh: the line to tell, or null when there is nothing to tell. */
function endOne(config: Config, ports: Ports, deps: TicketDeps, budget: ReviveBudget, session: TicketSession, path: string, rule: HandoffRule | null): string | null {
  const launch = config.launch
  const ticket = launch?.ticket
  if (launch === undefined || ticket === undefined) return null
  const found = resolveTicket(config, ticket, labelOf(session.ticket), [session])
  if ('problem' in found) return null
  if (ports.members.windows(launch.tmuxSession)?.includes(session.name) === true) return endRunning(config, ports, deps, budget, session, found, path, rule)
  if (session.isHandedOver === true) return followHandOver(config, ports, deps, session, found, path, rule)
  // The window is gone and nothing was handed over: the session is over when its ticket or pull request says so, and has stopped before it finished otherwise.
  const reading = readingOf(ports, found, session)
  if (reading === null) return null
  return reasonOf(reading, { repo: found.repo, number: session.ticket.number }, rule) === null ? revive(config, ports, deps, session, found, reading.read, budget) : clearWorktree(ports, deps, found.repoPath, session, path, false, ticket.worktrees, ticket.scratch)
}

/** The entries that starts which died left on the list of the starting sessions, so that their names are not taken for ticket sessions for ever. */
function dropLeftStarts(config: Config, ports: Ports, deps: TicketDeps): readonly string[] {
  const { paths } = deps
  const launch = config.launch
  if (paths === undefined || launch === undefined) return []
  const knownOf = (): ((name: string) => boolean) | null => {
    const windows = ports.members.windows(launch.tmuxSession)
    // Windows that cannot be listed are not windows that are gone.
    if (windows === null) return null
    const recorded = new Set(readTicketSessions(paths.ticketSessions).map((one) => one.name))
    return (name) => recorded.has(name) || windows.includes(name)
  }
  const { names, problem } = dropAbandoned(paths, knownOf, deps.now())
  if (problem !== null) return [`the list of the starting sessions was not cleaned: ${problem}`]
  return names.map((name) => `${name}: its start left no window and no record, so it is no longer counted as a ticket session`)
}

/** The ticket sessions that are over, ended at a refresh, and the ones the daemon gave back, started again. The lines to tell; none when every session goes on. */
export function endTicketSessions(config: Config, ports: Ports, deps: TicketDeps): readonly string[] {
  const ticket = config.launch?.ticket
  const path = deps.paths?.ticketSessions
  if (ticket === undefined || path === undefined) return []
  const rule = ticket.handoffLabel === undefined ? null : { handoffLabel: ticket.handoffLabel, requiredChecks: ticket.requiredChecks }
  const budget: ReviveBudget = { revived: 0 }
  const dropped = dropLeftStarts(config, ports, deps)
  writeSessionRepos(config, path)
  const ended = readTicketSessions(path).flatMap((session) => {
    const line = endOne(config, ports, deps, budget, session, path, rule)
    return line === null ? [] : [line]
  })
  return [...dropped, ...ended]
}
