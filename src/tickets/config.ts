import { isConfigPath as isPath } from '../paths.ts'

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
  /** The most ticket sessions at once */
  readonly maxSessions: number
  /** The label that hands a pull request to the merge daemon. None: a pull request is never taken as handed over */
  readonly handoffLabel?: string
  /** The checks that must have succeeded at the pull request's head before it counts as handed over */
  readonly requiredChecks: readonly string[]
}

export const DEFAULT_MAX_TICKET_SESSIONS = 6
export const DEFAULT_BRANCH_PREFIX = 'ticket/'

const KEYS = ['worktrees', 'repos', 'agent', 'branchPrefix', 'daemonLogins', 'maxSessions', 'handoffLabel', 'requiredChecks']
const AGENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const PREFIX = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*$/
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38}[A-Za-z0-9])?(?:\[bot\])?$/
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,49}$/
const REPO = /^(?:[A-Za-z0-9][A-Za-z0-9_.-]*\/)?[A-Za-z0-9][A-Za-z0-9_.-]*$/

export const TICKET_WORDS =
  'it takes worktrees (an absolute path), repos (an object of repository name to an absolute path), agent (a name), and optionally branchPrefix (folders ending in a slash, ticket/ by default), daemonLogins (a list of logins), maxSessions (1 to 50), handoffLabel (a label) and requiredChecks (a list of check names)'

/** The section as a value of its own type, or null when a key is not known or a value is of the wrong shape. */
export function parseTicket(raw: unknown): TicketConfig | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => !KEYS.includes(key))) return null
  const { worktrees, repos, agent, branchPrefix, daemonLogins, maxSessions, handoffLabel, requiredChecks } = raw
  if (!isPath(worktrees) || typeof agent !== 'string' || !AGENT.test(agent)) return null
  if (!isObject(repos) || Object.keys(repos).length === 0 || !Object.entries(repos).every(([name, path]) => REPO.test(name) && isPath(path))) return null
  if (branchPrefix !== undefined && !(typeof branchPrefix === 'string' && PREFIX.test(branchPrefix) && !branchPrefix.includes('..') && !branchPrefix.endsWith('.lock/'))) return null
  if (maxSessions !== undefined && !(typeof maxSessions === 'number' && Number.isInteger(maxSessions) && maxSessions >= 1 && maxSessions <= 50)) return null
  if (handoffLabel !== undefined && !(typeof handoffLabel === 'string' && LABEL.test(handoffLabel))) return null
  const logins = daemonLogins ?? []
  if (!Array.isArray(logins) || !logins.every((login) => typeof login === 'string' && LOGIN.test(login))) return null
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
  }
}
