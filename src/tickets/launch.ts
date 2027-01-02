import { join } from 'node:path'
import { shortError } from '../error-text.ts'
import { budgetGate } from '../budget/gate.ts'
import type { Config } from '../config.ts'
import { stateDir } from '../config.ts'
import { describePick, pickFor } from '../members/funding.ts'
import { startWatched, type WatchdogDeps } from '../members/lifecycle.ts'
import { planMember } from '../members/plan.ts'
import { ticketSpecOf } from '../members/plan.ts'
import { watchdogOf } from '../members/watchdog.ts'
import { expandHome } from '../paths.ts'
import type { Ports, TicketRead } from '../ports/index.ts'
import { areaBriefsOf } from './areas.ts'
import type { TicketConfig } from './config.ts'
import { estimateGuide } from '../sprint/estimate-guide.ts'
import { loadCompletions } from '../sprint/completion.ts'
import { setPointsUsage } from '../sprint/set-points.ts'
import { firstPrompt, type PromptFacts } from './first-prompt.ts'
import { approveTrustedImports } from './import-trust.ts'
import { deniedToolsOf, keptPathsOf, keyScopeOf, PROJECT_HOOK_NAMES, projectHookFilesOf } from './key-scope.ts'
import { envOf } from './build-config.ts'
import { placementOf } from './machines.ts'
import { freeBranch, otherWorktreeOf } from './leftover-worktree.ts'
import { labelOf } from './ref.ts'
import { orgLaunchRefusal } from './org-launch.ts'
import { trustedComments, untrustedReason } from './trust.ts'
import type { Resolved } from './resolve.ts'
import { releaseStartLock, startLockKey, takeStartLock } from './start-lock.ts'
import { readRecords } from '../store.ts'
import { readTicketSessions, withSession, updateTicketSessions } from './sessions.ts'
import { addStarting, removeStartingAndLog } from '../view/starting.ts'

/** What a start needs besides the team's own: the machine it runs on (the first label of its hostname, which a ticket's `Runs on:` line is compared with). */
export type TicketDeps = WatchdogDeps & {
  readonly machine: string
  /** Set on a machine that was asked over ssh to start the ticket: it starts the ticket or refuses it, and does not hand it on again */
  readonly isForwarded?: boolean
  /** Set on a run that the team of the ticket's Epic was asked for: it starts the ticket or refuses it, and does not look for another team */
  readonly isRouted?: boolean
  /** The member who starts the ticket (`--as`, or the name of the session that runs the command): the board item is taken for them, and refused when it is another's */
  readonly starter?: string
}

/** One session to start for a ticket that was read and found fit: where its work builds on, and what it was given back with, if it was. */
export type SessionRequest = {
  readonly found: Resolved
  /** The branch the session works on: the one the ticket gets, or the one a record names when the session is started again */
  readonly branch: string
  readonly read: TicketRead
  /** The base the ticket names; kept in the record, and what the first message says the branch was made from */
  readonly base: string
  /** What a new worktree starts from when the branch does not exist: the base, or the branch itself when it is taken back (the remote's copy of it) */
  readonly from: string
  /** The words of the merge daemon that took the pull request back; the session goes on with the branch as it is */
  readonly returned?: { readonly words?: string }
  /** The session before it stopped before it finished: the session is told to go on from the branch as it is */
  readonly restarted?: boolean
  /** The member the session works for: who started it, kept in the record so that a session started again works for the same one */
  readonly member?: string
  readonly isDryRun: boolean
}

const message = (error: unknown): string => shortError(error)

/** What the session is told about handing its pull request over: nothing when the team names no label. */
/** What a session is told of estimating: the command, the field, and what the finished issues took when the team has a record of them. */
function estimateOf(config: Config, deps: TicketDeps): NonNullable<PromptFacts['estimate']> {
  const guide = deps.paths === undefined ? null : estimateGuide(loadCompletions(deps.paths))
  return { command: setPointsUsage(config), field: config.sprint?.pointsField ?? '', ...(guide === null ? {} : { guide }) }
}

const handoffOf = (ticket: TicketConfig): PromptFacts['handoff'] => (ticket.handoffLabel === undefined ? undefined : { label: ticket.handoffLabel, requiredChecks: ticket.requiredChecks })

/** Starts the session: the funding pick and the budget gate as for a member, the worktree (kept as it is when it is already there), the window, and the record. */
export function launchSession(config: Config, ports: Ports, deps: TicketDeps, request: SessionRequest): string {
  const ticket = config.launch?.ticket
  if (ticket === undefined || deps.paths === undefined) return 'the team has no launch.ticket in its configuration, so it makes no ticket sessions'
  const { found, branch, read, base, from, returned, restarted, member, isDryRun } = request
  const { ref, name } = found
  const untrusted = untrustedReason(name, labelOf(ref), read.authorAssociation)
  if (untrusted !== null) return untrusted
  const outsideOrg = orgLaunchRefusal(config, deps.paths.talk, member === undefined ? [ticket.agent] : [ticket.agent, member])
  if (outsideOrg !== null) return `${name}: not started: ${outsideOrg}`
  const { kept: comments, others } = trustedComments(read.comments)
  const areas = areaBriefsOf(ticket.areas, read.labels)
  if ('problem' in areas) return `${name}: not started: ${areas.problem}`
  const spec = ticketSpecOf(config, name, member)
  const gate = budgetGate(config, ports, spec, deps.budgetPath, deps.now())
  if (gate.refusal !== undefined) return `${name}: not started: ${gate.refusal}`
  const outcome = pickFor(ports, spec)
  if (outcome.kind === 'none' || outcome.kind === 'unguarded') return `${name}: not started: ${outcome.reason}`
  const dir = join(expandHome(ticket.worktrees), name)
  // A machine that names a user runs the team's sessions as that user, under that user's own login: the account the node picked is not theirs to use.
  const user = placementOf(deps.machine, ticket.machines ?? {}).machine?.user
  const state = deps.paths.dir
  // The plan names the worktree's folder and checks that it is there, so it is made once the worktree is.
  const makePlan = () => planMember(config, name, stateDir(), process.env.PATH, ports.launchers, {
    pickedEnv: outcome.kind === 'picked' ? outcome.pick.env : {},
    ...(gate.model === undefined ? {} : { model: gate.model }),
    ticket: { dir, agent: ticket.agent, ...(user === undefined ? {} : { user }), ...(member === undefined ? {} : { member }), message: firstPrompt({ ticket: { ref, title: read.title, body: read.body, comments, othersLeftOut: others }, branch, base, handoff: handoffOf(ticket), ...(config.sprint === undefined ? {} : { estimate: estimateOf(config, deps) }), ...(areas.length === 0 ? {} : { areas }), ...(returned === undefined ? {} : { returned }), ...(restarted === true ? { restarted } : {}) }), denied: deniedToolsOf(keyScopeOf(config), state, projectHookFilesOf(dir)), kept: keptPathsOf(keyScopeOf(config), state, projectHookFilesOf(dir)), env: envOf(ticket.env, found.repo, name) },
  })
  const account = outcome.kind === 'picked' ? `\n${name}: ${describePick(outcome.pick)}` : outcome.kind === 'failed' ? `\n${name}: the account could not be picked (${outcome.reason}); it starts on its own settings` : ''
  if (isDryRun) return `${name}: would start in ${dir} on ${branch} from ${from}, on ${spec.product ?? 'claude-code'}${member === undefined ? '' : ` as the launch entry of ${member}`}${account}`
  const record = { name, ticket: ref, repo: found.repo, branch, base, worktree: dir, ...(member === undefined ? {} : { member }), ...(user === undefined ? {} : { user }), ...(outcome.kind === 'picked' && outcome.pick.source !== undefined ? { source: outcome.pick.source } : {}), startedAt: deps.now().toISOString() }
  const configDir = spec.configDir === undefined ? (outcome.kind === 'picked' ? outcome.pick.env.CLAUDE_CONFIG_DIR : undefined) : expandHome(spec.configDir)
  return begin({ config, ports, deps, repoPath: found.repoPath, dir, from, account, record, configDir, repo: found.repo, isUserSession: user !== undefined }, makePlan)
}

type Begun = {
  readonly config: Config
  readonly ports: Ports
  readonly deps: TicketDeps
  readonly repoPath: string
  readonly dir: string
  readonly from: string
  readonly account: string
  readonly record: Parameters<typeof withSession>[1]
  /** The configuration folder of the login the session starts under; none when it starts under the home folder's */
  readonly configDir: string | undefined
  /** The repository the ticket is of (`owner/name`), for the base commit that GitHub names */
  readonly repo: string
  /** The session runs as an operating-system user of its own, whose trust answers the harness does not write */
  readonly isUserSession: boolean
}

/**
 * Why a session is not started in the worktree, or null: it holds a project hook, settings or MCP file (`PROJECT_HOOK_NAMES`) that the base, as GitHub names
 * it, does not (the comparison is with the common ancestor of the worktree and that commit), which would run its code as the session starts. However the file came to be there, a person looks at it first; the guards that refuse a session the writing of
 * it are a deterrent, and this is what holds.
 */
function projectHooksProblem(ports: Ports, dir: string, baseCommit: string, base: string): string | null {
  const changed = ports.worktrees.changedFrom(dir, baseCommit, PROJECT_HOOK_NAMES)
  if (changed === null) return `the worktree's project hook files could not be compared with ${base}, so no session is started in it until a person looks`
  if (changed.length === 0) return null
  const shown = changed.slice(0, 5).join(', ')
  return `the worktree has ${shown}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''} that ${base} does not have: they run code the next time a session starts there, so a person looks at them first`
}

/**
 * When the worktree could not be made because another worktree holds the branch (a finished session's, left behind under another name), frees the branch (see
 * `freeBranch`) and makes the worktree once more. Null when it was made; the text of why it could not be, else. Any other failure is thrown again.
 */
function retryFreeingBranch(started: Begun, error: unknown, request: Parameters<Ports['worktrees']['add']>[0]): string | null {
  const { ports, deps, repoPath, config, record } = started
  const other = otherWorktreeOf(message(error))
  const folder = config.launch?.ticket?.worktrees
  if (other === null || folder === undefined) throw error
  const sessions = deps.paths === undefined ? [] : readTicketSessions(deps.paths.ticketSessions)
  const windows = ports.members.windows(config.launch?.tmuxSession ?? '')
  const freed = freeBranch(ports, repoPath, { other, worktrees: expandHome(folder), sessions, windows }, record.name, record.branch)
  if (freed !== null) return freed
  ports.worktrees.add(request)
  return null
}

/**
 * Looks for the ticket's worktree and makes it when it is missing, under the ticket's start lock: two starts of one ticket that both found it missing would both
 * make it, and the one that lost must not take away what the winner works in. A text is why it was not made; otherwise whether it was there already.
 */
function makeWorktree(started: Begun, baseSha: string): { readonly isThere: boolean } | string {
  const { ports, deps, repoPath, dir, from, config, record, repo } = started
  const name = record.name
  const lock = deps.paths?.ticketStartLock(startLockKey(repo, record.ticket.number, repoPath))
  if (lock !== undefined && !takeStartLock(lock)) return `${name}: not started: another start of this ticket is making its worktree`
  try {
    const isThere = ports.worktrees.state(dir) !== null
    if (isThere) return { isThere }
    const request = { repoPath, dir, branch: record.branch, base: from, repo, ...(from === record.base ? { startAt: baseSha } : {}) }
    try {
      ports.worktrees.add(request)
    } catch (error) {
      const refusal = retryFreeingBranch(started, error, request)
      if (refusal !== null) return refusal
    }
    return { isThere }
  } catch (error) {
    return `${name}: not started: the worktree could not be made: ${message(error)}`
  } finally {
    if (lock !== undefined) releaseStartLock(lock)
  }
}

/** Makes the worktree unless it is there, starts the window, and keeps the record; a worktree made here is removed again when the window cannot be started. */
function begin(started: Begun, makePlan: () => ReturnType<typeof planMember>): string {
  const { ports, deps, repoPath, dir, account, config, record, repo } = started
  const { name } = record
  const session = config.launch?.tmuxSession ?? ''
  // The base is what GitHub says it is at every start (a start, a restart, a take-back), never a ref of the clone, which a session can move.
  const baseSha = ports.tickets.baseCommitOf(repo, record.base)
  if (baseSha === null) return `${name}: not started: GitHub did not name the commit of ${record.base}, so the worktree's project hook files cannot be compared with it`
  if (!ports.worktrees.fetchCommit(repoPath, repo, baseSha)) return `${name}: not started: the commit ${baseSha.slice(0, 12)} of ${record.base} could not be fetched from ${repo}`
  const made = makeWorktree(started, baseSha)
  if (typeof made === 'string') return made
  const { isThere } = made
  const undo = (): void => (isThere ? undefined : removeQuietly(ports, repoPath, dir))
  const unsafe = projectHooksProblem(ports, dir, baseSha, record.base)
  if (unsafe !== null) {
    undo()
    return `${name}: not started: ${unsafe}`
  }
  const planned = makePlan()
  if ('problem' in planned) {
    undo()
    return `${name}: ${planned.problem}`
  }
  const importsNote = started.isUserSession ? '' : approveImports(ports, config.launch?.ticket, dir, started.configDir)
  // The copy another account judges from names the session before its window is there; the record does only after.
  const unlisted = deps.paths === undefined ? null : addStarting(deps.paths, record)
  if (unlisted !== null) {
    undo()
    return `${name}: not started: ${unlisted}`
  }
  // A window that is open and not yet in the record keeps its entry: without it the session would be judged as one outside the team.
  let isUnrecorded = false
  try {
    const path = deps.paths?.ticketSessions ?? ''
    // A record that cannot be written back stops the start before a window is there for it.
    readRecords(path)
    const watchdog = watchdogOf(planned.spec)
    const result = watchdog === null ? (ports.members.start(session, planned.plan), { isStarted: true, text: `${name}: started in ${dir}` }) : startWatched(ports, session, planned.plan, planned.spec, watchdog, deps)
    if (!result.isStarted) {
      undo()
      return `${result.text}${importsNote}`
    }
    isUnrecorded = true
    updateTicketSessions(path, (sessions) => withSession(sessions, record))
    isUnrecorded = false
    return `${result.text}${account}`
  } catch (error) {
    undo()
    return `${name}: could not start: ${message(error)}`
  } finally {
    if (deps.paths !== undefined && !isUnrecorded) removeStartingAndLog(deps.paths, name)
  }
}

/**
 * Tells the product that the imports of the worktree's instruction files are approved, when the team lists the folders it trusts and all imports lie under them.
 * Returns what the harness saw when it did not approve, as a sentence for a start that then fails at the question about them; empty when it approved or has no list.
 */
function approveImports(ports: Ports, ticket: TicketConfig | undefined, dir: string, configDir: string | undefined): string {
  if (ticket?.trustedImports === undefined) return ''
  try {
    const trust = approveTrustedImports(ports.projectTrust, ticket.trustedImports.map(expandHome), dir, configDir)
    if (trust === 'approved') return ''
    if (trust === 'no-imports') return ' The harness found no file imported from outside the worktree by its instruction files.'
    return ` Its instruction files import files from outside the worktree that do not all lie under launch.ticket.trustedImports: ${ports.projectTrust.outsideImports(dir).slice(0, 3).join(', ')}.`
  } catch (error) {
    return ` The imports could not be approved: ${shortError(error)}`
  }
}

function removeQuietly(ports: Ports, repoPath: string, dir: string): void {
  try {
    ports.worktrees.remove(repoPath, dir)
  } catch {
    // A worktree that holds changes stays; the record does not name it, and the next start for the ticket finds it there.
  }
}
