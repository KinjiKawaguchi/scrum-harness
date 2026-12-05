import { join } from 'node:path'
import { budgetGate } from '../budget/gate.ts'
import type { Config } from '../config.ts'
import { stateDir } from '../config.ts'
import { describePick, pickFor } from '../members/funding.ts'
import { startWatched, type WatchdogDeps } from '../members/lifecycle.ts'
import { planMember, specOf } from '../members/plan.ts'
import { watchdogOf } from '../members/watchdog.ts'
import { expandHome } from '../paths.ts'
import type { Ports } from '../ports/index.ts'
import { firstPrompt } from './first-prompt.ts'
import { labelOf, type TicketRef } from './ref.ts'
import { resolveTicket } from './resolve.ts'
import { readTicketSessions, saveTicketSessions, withSession } from './sessions.ts'
import { baseOf, runsOn } from './ticket-lines.ts'

/** What a start needs besides the team's own: the machine it runs on (the name a ticket's `Runs on:` line is compared with). */
export type TicketDeps = WatchdogDeps & { readonly machine: string }

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 200)

/**
 * `scrum ticket start <repo>#<n> [--dry-run]`: a session for the ticket, named after it, in a new worktree on the ticket's branch from the base it names,
 * whose first message is the ticket. Refused, with the reason, when the team has no ticket sessions, the ticket is not one of the team's or is closed, the
 * session exists or the most there may be run, the ticket must run on another machine, or no funding source is under its threshold.
 */
export function startTicket(config: Config, ports: Ports, deps: TicketDeps, text: string, isDryRun: boolean): string {
  const ticket = config.launch?.ticket
  const launch = config.launch
  if (launch === undefined || ticket === undefined || deps.paths === undefined) return 'the team has no launch.ticket in its configuration, so it makes no ticket sessions'
  const found = resolveTicket(config, ticket, text)
  if ('problem' in found) return found.problem
  const { ref, name, repo, repoPath } = found
  const sessions = readTicketSessions(deps.paths.ticketSessions)
  if (sessions.some((one) => one.name === name) || ports.members.windows(launch.tmuxSession)?.includes(name) === true) return `${name}: not started: a session for ${labelOf(ref)} exists already`
  if (sessions.length >= ticket.maxSessions) return `${name}: not started: ${sessions.length} ticket sessions run already (launch.ticket.maxSessions is ${ticket.maxSessions})`
  const read = ports.tickets.read(repo, ref.number)
  if (read === null) return `${name}: not started: ${labelOf(ref)} could not be read`
  if (!read.isOpen) return `${name}: not started: ${labelOf(ref)} is closed`
  const base = baseOf(read.body, read.defaultBranch)
  if ('problem' in base) return `${name}: not started: ${base.problem}`
  const where = runsOn(read.body)
  if (where !== null && where.toLowerCase() !== deps.machine.toLowerCase()) return `${name}: not started: ${labelOf(ref)} must run on ${where}, and this is ${deps.machine}: start it there`
  const gate = budgetGate(config, ports, specOf(config, name), deps.budgetPath, deps.now())
  if (gate.refusal !== undefined) return `${name}: not started: ${gate.refusal}`
  const outcome = pickFor(ports, specOf(config, name))
  if (outcome.kind === 'none' || outcome.kind === 'unguarded') return `${name}: not started: ${outcome.reason}`
  const dir = join(expandHome(ticket.worktrees), name)
  const branch = name
  // The plan names the worktree's folder and checks that it is there, so it is made once the worktree is.
  const planned = () => planMember(config, name, stateDir(), process.env.PATH, ports.launchers, {
    pickedEnv: outcome.kind === 'picked' ? outcome.pick.env : {},
    ...(gate.model === undefined ? {} : { model: gate.model }),
    ticket: { dir, agent: ticket.agent, message: firstPrompt({ ticket: { ref, title: read.title, body: read.body, comments: read.comments }, branch, base: base.branch }) },
  })
  const account = outcome.kind === 'picked' ? `\n${name}: ${describePick(outcome.pick)}` : outcome.kind === 'failed' ? `\n${name}: the account could not be picked (${outcome.reason}); it starts on its own settings` : ''
  if (isDryRun) return `${name}: would start in ${dir} on ${branch} from ${base.branch}${account}`
  return begin({ config, ports, deps, name, ref, repoPath, dir, branch, base: base.branch, source: outcome.kind === 'picked' ? outcome.pick.source : undefined, account }, planned)
}

type Begun = { readonly config: Config; readonly ports: Ports; readonly deps: TicketDeps; readonly name: string; readonly ref: TicketRef; readonly repoPath: string; readonly dir: string; readonly branch: string; readonly base: string; readonly source: string | undefined; readonly account: string }

/** Makes the worktree, starts the window, and keeps the record; the worktree is removed again when the window cannot be started. */
function begin(started: Begun, makePlan: () => ReturnType<typeof planMember>): string {
  const { ports, deps, name, ref, repoPath, dir, branch, base, source, account, config } = started
  const session = config.launch?.tmuxSession ?? ''
  try {
    ports.worktrees.add({ repoPath, dir, branch, base })
  } catch (error) {
    return `${name}: not started: the worktree could not be made: ${message(error)}`
  }
  const planned = makePlan()
  if ('problem' in planned) {
    removeQuietly(ports, repoPath, dir)
    return `${name}: ${planned.problem}`
  }
  try {
    const watchdog = watchdogOf(planned.spec)
    const result = watchdog === null ? (ports.members.start(session, planned.plan), { isStarted: true, text: `${name}: started in ${dir}` }) : startWatched(ports, session, planned.plan, planned.spec, watchdog, deps)
    if (!result.isStarted) {
      removeQuietly(ports, repoPath, dir)
      return result.text
    }
    const path = deps.paths?.ticketSessions ?? ''
    saveTicketSessions(path, withSession(readTicketSessions(path), { name, ticket: ref, branch, base, worktree: dir, ...(source === undefined ? {} : { source }), startedAt: deps.now().toISOString() }))
    return `${result.text}${account}`
  } catch (error) {
    removeQuietly(ports, repoPath, dir)
    return `${name}: could not start: ${message(error)}`
  }
}

function removeQuietly(ports: Ports, repoPath: string, dir: string): void {
  try {
    ports.worktrees.remove(repoPath, dir)
  } catch {
    // A worktree that holds changes stays; the record does not name it, and the next start for the ticket finds it there.
  }
}
