import { isConfigPath as isPath } from '../paths.ts'
import { BUILD_WORDS, parseScratch, parseSessionEnv, type SessionEnv } from './build-config.ts'
import { DISPATCH_WORDS, parseTicketDispatch, type TicketDispatch } from './dispatch-config.ts'
import { LIVENESS_WORDS, parseLiveness, type TicketLiveness } from './liveness-config.ts'
import { EPICS_WORDS, parseEpics, type EpicsConfig } from './epics.ts'
import { isCommandWords, MACHINE_WORDS, parseMachines, type Machines } from './machines.ts'
import { AREAS_WORDS, parseAreas, type TicketArea } from './areas.ts'

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The `launch.ticket` section: how a session made for one ticket is started and when it ends. Ticket sessions are off when it is absent. */
export type TicketConfig = {
  /** Where the sessions' worktrees are made: one folder under this path for each session, named after it. The harness makes and removes these folders, and only these. */
  readonly worktrees: string
  /** The clone of each repository a ticket can be for, by the repository's name (`app`, or `acme/app` when the owner matters) */
  readonly repos: Readonly<Record<string, string>>
  /** The standing worker identity of the team's unit in the org definition (`<Unit>Worker`): every ticket session runs the node's MCP server as it, and counts as it for the org check */
  readonly agent: string
  /** What a ticket's branch name starts with, before the session's name (`ticket/app-42`): empty, or folders ending in a slash */
  readonly branchPrefix: string
  /** The logins whose comments on a pull request count as the merge daemon's words. Anyone can comment on a public repository, so a session started again for a pull request the daemon gave back is shown the newest comment of one of these and no other; none listed, and it is shown none */
  readonly daemonLogins: readonly string[]
  /** What the merge daemon's comment starts with (without case). The daemon and the sessions often write as one login, so the login alone cannot tell a comment of the daemon from a `head:` comment of a session. None: any text of a listed login */
  readonly daemonStart?: string
  /** The most ticket sessions at once */
  readonly maxSessions: number
  /** The label that hands a pull request to the merge daemon. None: a pull request is never taken as handed over */
  readonly handoffLabel?: string
  /** The checks that must have succeeded at the pull request's head before it counts as handed over */
  readonly requiredChecks: readonly string[]
  /** The machines a ticket's `Runs on:` line can name, and how to reach each. None: the line is compared with this machine's hostname only */
  readonly machines?: Machines
  /** Where each Epic's team is, so that a ticket is started by the team of its parent Epic. None: the team asked starts every ticket of its repositories */
  readonly epics?: EpicsConfig
  /** The program that lists the keys granted to agents on the node the team's Workers call (`agency agent-key list`, on the machine that has the node's data): what the warning of an expiring key reads */
  readonly grants?: { readonly command: readonly string[] }
  /** Folders whose files a ticket session may import from outside its worktree without being asked (real paths). A worktree whose instruction files import anything outside them is not approved, and the session asks. None: the session always asks */
  readonly trustedImports?: readonly string[]
  /** The Epic this team is for, as `owner/name#number`; `epic-team create` writes it, and a ticket is routed to the team only when its parent is this issue */
  readonly epic?: string
  /** How many minutes a machine's report of its ticket sessions counts (10 by default); after that the sessions are shown as unknown (not as stopped) until it reports again */
  readonly remoteReportMinutes?: number
  /** The machine of `machines` whose node serves the team: the refresh of any other machine sends it what that machine's ticket sessions do (`scrum ticket report` there). None: nothing is sent */
  readonly nodeMachine?: string
  /** Starts sessions for the tickets that are ready, by itself, within the limits of this machine. None: sessions are started by hand (`scrum ticket start`) */
  readonly dispatch?: TicketDispatch
  /** The areas of the team's work, by a label of the ticket: whom the dispatch takes a ticket of the area for, and the brief its session is given. None: every ticket is taken for `dispatch.as`, with no brief */
  readonly areas?: readonly TicketArea[]
  /** How a window that shows a question is dealt with. None: the defaults (10 minutes, and the questions the harness knows) */
  readonly liveness?: TicketLiveness
  /** The environment a session is started with, by repository (`*` for all): where a build puts its files, how much debug information it keeps */
  readonly env?: SessionEnv
  /** Folders (each ending in `{name}`) removed with the session's worktree: the build caches that were made for it */
  readonly scratch?: readonly string[]
}

export const DEFAULT_MAX_TICKET_SESSIONS = 6
export const DEFAULT_BRANCH_PREFIX = 'ticket/'
export const DEFAULT_REMOTE_REPORT_MINUTES = 10

const KEYS = ['worktrees', 'repos', 'agent', 'branchPrefix', 'daemonLogins', 'maxSessions', 'handoffLabel', 'requiredChecks', 'daemonStart', 'machines', 'epics', 'grants', 'epic', 'trustedImports', 'remoteReportMinutes', 'nodeMachine', 'dispatch', 'areas', 'liveness', 'env', 'scratch']
export const AGENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const PREFIX = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*$/
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38}[A-Za-z0-9])?(?:\[bot\])?$/
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,49}$/
const START = /^[^\u0000-\u001f\u007f]{1,80}$/
/** An issue by its repository's full name and number */
export const EPIC_REF = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*#[1-9][0-9]{0,8}$/

const REPO = /^(?:[A-Za-z0-9][A-Za-z0-9_.-]*\/)?[A-Za-z0-9][A-Za-z0-9_.-]*$/

export const TICKET_WORDS =
  'it takes worktrees (an absolute path), repos (an object of repository name to an absolute path), agent (a name), and optionally branchPrefix (folders ending in a slash, ticket/ by default), daemonLogins (a list of logins), maxSessions (1 to 50), handoffLabel (a label), requiredChecks (a list of check names), daemonStart (what the merge daemon\'s comment starts with) machines (' + MACHINE_WORDS + ') epics (' + EPICS_WORDS + ') and grants (an object with command: a list of words, the first an absolute path, that prints the keys granted on the node) trustedImports (a list of absolute folders whose files a session may import from outside its worktree) and remoteReportMinutes (1 to 1440, how long a report of another machine counts, 10 by default) nodeMachine (a name of machines that has an ssh: the machine whose node serves the team, which the other machines tell of their ticket sessions) dispatch (' + DISPATCH_WORDS + ') ' + AREAS_WORDS + ' and liveness (' + LIVENESS_WORDS + ') ' + BUILD_WORDS

/** What the settings a team's definition may give are, each as the section itself takes it. */
export const isBranchPrefix = (value: unknown): value is string => typeof value === 'string' && PREFIX.test(value) && !value.includes('..') && !value.endsWith('.lock/')
export const isMaxSessions = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 50
export const isHandoffLabel = (value: unknown): value is string => typeof value === 'string' && LABEL.test(value)
export const isReportMinutes = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1440

/** The section as a value of its own type, or null when a key is not known or a value is of the wrong shape. */
export function parseTicket(raw: unknown): TicketConfig | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => !KEYS.includes(key))) return null
  const { worktrees, repos, agent, branchPrefix, daemonLogins, maxSessions, handoffLabel, requiredChecks, daemonStart, machines, epics, grants, epic, trustedImports, remoteReportMinutes, nodeMachine, dispatch, areas, liveness, env, scratch } = raw
  if (!isPath(worktrees) || typeof agent !== 'string' || !AGENT.test(agent)) return null
  if (!isObject(repos) || Object.keys(repos).length === 0 || !Object.entries(repos).every(([name, path]) => REPO.test(name) && isPath(path))) return null
  if (branchPrefix !== undefined && !isBranchPrefix(branchPrefix)) return null
  if (maxSessions !== undefined && !isMaxSessions(maxSessions)) return null
  if (handoffLabel !== undefined && !isHandoffLabel(handoffLabel)) return null
  const logins = daemonLogins ?? []
  if (!Array.isArray(logins) || !logins.every((login) => typeof login === 'string' && LOGIN.test(login))) return null
  if (daemonStart !== undefined && !(typeof daemonStart === 'string' && START.test(daemonStart.trim()) && daemonStart.trim() !== '')) return null
  const parsedMachines = machines === undefined ? undefined : parseMachines(machines)
  if (parsedMachines === null) return null
  const parsedEpics = epics === undefined ? undefined : parseEpics(epics)
  if (parsedEpics === null) return null
  const isGrants = grants === undefined || (typeof grants === 'object' && grants !== null && !Array.isArray(grants) && Object.keys(grants).join() === 'command' && isCommandWords((grants as { command?: unknown }).command, true))
  if (!isGrants) return null
  if (epic !== undefined && !(typeof epic === 'string' && EPIC_REF.test(epic))) return null
  if (trustedImports !== undefined && !(Array.isArray(trustedImports) && trustedImports.every((path) => isPath(path) && path !== '/' && path !== '~/'))) return null
  if (remoteReportMinutes !== undefined && !isReportMinutes(remoteReportMinutes)) return null
  if (nodeMachine !== undefined && !(typeof nodeMachine === 'string' && parsedMachines !== undefined && Object.hasOwn(parsedMachines, nodeMachine) && parsedMachines[nodeMachine]?.ssh !== undefined)) return null
  const parsedDispatch = dispatch === undefined ? undefined : parseTicketDispatch(dispatch)
  if (parsedDispatch === null) return null
  const parsedAreas = areas === undefined ? undefined : parseAreas(areas)
  if (parsedAreas === null) return null
  const parsedLiveness = liveness === undefined ? undefined : parseLiveness(liveness)
  if (parsedLiveness === null) return null
  const parsedEnv = env === undefined ? undefined : parseSessionEnv(env)
  const parsedScratch = scratch === undefined ? undefined : parseScratch(scratch)
  if (parsedEnv === null || parsedScratch === null) return null
  const checks = requiredChecks ?? []
  if (!Array.isArray(checks) || !checks.every((name) => typeof name === 'string' && LABEL.test(name))) return null
  return {
    worktrees,
    repos: repos as Readonly<Record<string, string>>,
    agent,
    branchPrefix: (branchPrefix as string | undefined) ?? DEFAULT_BRANCH_PREFIX,
    daemonLogins: logins as readonly string[],
    maxSessions: (maxSessions as number | undefined) ?? DEFAULT_MAX_TICKET_SESSIONS,
    ...(handoffLabel === undefined ? {} : { handoffLabel }),
    requiredChecks: checks as readonly string[],
    ...(remoteReportMinutes === undefined ? {} : { remoteReportMinutes: remoteReportMinutes as number }),
    ...(nodeMachine === undefined ? {} : { nodeMachine: nodeMachine as string }),
    ...(daemonStart === undefined ? {} : { daemonStart: (daemonStart as string).trim() }),
    ...(parsedMachines === undefined ? {} : { machines: parsedMachines }),
    ...(parsedEpics === undefined ? {} : { epics: parsedEpics }),
    ...(trustedImports === undefined ? {} : { trustedImports: trustedImports as readonly string[] }),
    ...(epic === undefined ? {} : { epic: epic as string }),
    ...(parsedDispatch === undefined ? {} : { dispatch: parsedDispatch }),
    ...(parsedAreas === undefined ? {} : { areas: parsedAreas }),
    ...(parsedLiveness === undefined ? {} : { liveness: parsedLiveness }),
    ...(parsedEnv === undefined ? {} : { env: parsedEnv }),
    ...(parsedScratch === undefined ? {} : { scratch: parsedScratch }),
    ...(grants === undefined ? {} : { grants: { command: (grants as { command: readonly string[] }).command } }),
  }
}
