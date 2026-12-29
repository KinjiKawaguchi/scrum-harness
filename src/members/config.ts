import type { BudgetConfig } from '../budget/config.ts'
import { parseBudget } from '../budget/config.ts'
import type { TicketConfig } from '../tickets/config.ts'
import { AGENT, parseTicket, TICKET_WORDS } from '../tickets/config.ts'

/**
 * How a team's members are started and found: the one place that says where each runs. Names, directories, and models are values of a team, so they
 * live only in the configuration file.
 */
export type Product = 'claude-code' | 'codex'
export type Permissions = 'ask' | 'skip'
export type Sandbox = 'read-only' | 'workspace-write' | 'danger-full-access'

/** What a Codex member is told when it has been idle too long. */
export type Continuation = { readonly text: string; readonly afterMinutes: number }

export type MemberSpec = {
  /** The working directory: an absolute path, or one under `~/` */
  readonly dir?: string
  /** A file holding the first message the member is started with */
  readonly brief?: string
  /**
   * A file the previous session leaves for the next one (the lead's notes for its restart). When the file is there at a start, the first message tells the
   * session to read it first, whether the start is new or a resume; when it is not, nothing is said of it.
   */
  readonly handoff?: string
  readonly product?: Product
  readonly model?: string
  /** The model this member starts on while the team's weekly budget is at `warning`; replaces `launch.budget.warningModel` of its product */
  readonly warningModel?: string
  readonly effort?: string
  /** `skip` starts the member without permission prompts; it is never a default and has to be written next to the member */
  readonly permissions?: Permissions
  /** Codex only: how much the member's commands may touch (`-s`). Left to the user's Codex configuration when absent */
  readonly sandbox?: Sandbox
  /**
   * The startup watchdog: after the member is started it has this many seconds (5 to 600) to show a sign of life (a hook heartbeat or a live session record).
   * If it does not, its window is closed and it is started again, `startupRetries` more times (0 to 5, default 2), and then it is reported as a finding.
   * Off unless set, except for a Codex member (60 seconds), since a session started alone has been seen to hang before its first hook.
   */
  readonly startupSeconds?: number
  /**
   * Codex asks "Do you trust the contents of this directory?" the first time it runs in one, and Claude Code asks "Quick safety check: Is this a project you
   * created or one you trust?" the first time a login runs in a folder; each waits for an answer that no one is there to give.
   * With `trustDirectory: true` the harness answers Yes for the member's own working directory, which the owner chose by configuring the member (and
   * for Claude Code only the plain question: one that says the folder brings hooks or servers that run code is left to a person). The member is then watched
   * at its start (60 seconds, unless `startupSeconds` is set) so that there is someone to answer.
   * Trusting a directory lets the product load its project-local config, hooks, and exec policies, so it is never a default.
   */
  readonly trustDirectory?: boolean
  /**
   * Codex ends its turn and waits for a next message that no one sends, for example after saying "continuing...". For a Codex member with `continuation`,
   * the harness types `text` into its window once it has been idle at its prompt for `afterMinutes` (default 10), at most once for each stretch of
   * idleness, and not while an acknowledgement of its idleness is in force. The notice that it did so is in the output of `scrum refresh`, in the event
   * log, and as the finding M-CONTINUED for the TechLead. Claude Code members are not given this: they go on by themselves.
   */
  readonly continuation?: Continuation
  readonly startupRetries?: number
  /** The Claude Code configuration directory (`CLAUDE_CONFIG_DIR`) the member runs under, for a team that uses more than one subscription */
  readonly configDir?: string
  /** The operating-system user the member runs as, in that user's home and under that user's own login (see docs/team-os-user.md); none: it runs as the harness's user */
  readonly user?: string
  /**
   * Where the member's Rust builds put their output (`CARGO_TARGET_DIR`): one directory for all its branches, so that the members' builds together stay within the
   * disk of a shared build machine. Absent: `cargo-target/<member>` of the state directory. `false` sets neither this nor `CARGO_INCREMENTAL`, and leaves cargo's own
   * choice (`target/` beside each project, with incremental data) to the member.
   */
  readonly cargoTarget?: string | false
}

/**
 * The funding command: the node's `agency funding` (a program and its first arguments). At the start of a member the harness runs `<command> pick --tool
 * <claude|codex> [--dir <dir>]`, which answers the account the session should run under; see `docs/agency-runtime.md`.
 */
export type FundingConfig = {
  /** An absolute path (or one under `~/`), then the arguments that come before `pick` */
  readonly command: readonly string[]
  /** The node's data directory, when it is not the default */
  readonly dir?: string
  /** `scrum refresh` moves one member that runs on a source past its threshold, at most every 30 minutes (see move.ts). Off unless true */
  readonly autoMove?: boolean
}

/**
 * The node's MCP server, which each member is started with its own entry for (`agency mcp --org <org> --team <team> --as <member>`). `command` is the node's
 * program: a word looked up on the PATH, or an absolute path (or one under `~/`). Off when absent.
 */
export type McpConfig = {
  readonly org: string
  readonly team: string
  readonly command: string
  /** The hooks send each agent's timeline to the node (`timeline/`). Off when absent */
  readonly timeline?: true
}

/** The program the node's MCP server is started with, unless `launch.mcp.command` names another. */
export const DEFAULT_MCP_COMMAND = 'agency'

export type LaunchConfig = {
  /** Each member is started with an entry for the node's MCP server, under its own name. Off when absent */
  readonly mcp?: McpConfig
  /** The team's weekly budget is asked of the node: a cheaper model at `warning`, no new work at `over`. Off when absent */
  readonly budget?: BudgetConfig
  /** Which account a member's session runs under is asked of the node at each start. Off when absent */
  readonly funding?: FundingConfig
  /** Sessions made for one ticket and ended when its work is done (see tickets/). Off when absent */
  readonly ticket?: TicketConfig
  /** The assignee that ticket sessions started by another team's node share on this team's board; a team that starts the sessions itself names it in `ticket.agent` */
  readonly ticketAgent?: string
  /** The tmux session the members' windows are in */
  readonly tmuxSession: string
  /** What a member that does not say otherwise gets */
  readonly defaults: MemberSpec
  readonly members: Readonly<Record<string, MemberSpec>>
  /** Windows of the session that are not members (for example a shell), left out of the drift report */
  readonly ignoreWindows: readonly string[]
}

const WORD = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/
const SETTING = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/
const PRODUCTS: readonly Product[] = ['claude-code', 'codex']
const SANDBOXES: readonly Sandbox[] = ['read-only', 'workspace-write', 'danger-full-access']
const PERMISSIONS: readonly Permissions[] = ['ask', 'skip']
const KEYS = ['dir', 'brief', 'product', 'model', 'effort', 'permissions', 'sandbox', 'configDir', 'user', 'cargoTarget', 'startupSeconds', 'startupRetries', 'trustDirectory', 'warningModel', 'continuation', 'handoff'] as const

/** An account name of a Linux machine: what `useradd` takes, in lower case. */
export const OS_USER = /^[a-z_][a-z0-9_-]{0,31}$/

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
export const isPath = (value: unknown): value is string => typeof value === 'string' && (value.startsWith('/') || value.startsWith('~/')) && value.length > 1
const isWhole = (value: unknown, min: number, max: number): boolean => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
export const isSetting = (value: unknown): value is string => typeof value === 'string' && SETTING.test(value)

/** The default time a Codex member may sit idle before it is told to go on. */
export const DEFAULT_CONTINUE_MINUTES = 10

/** A `continuation` setting, or null when it is of the wrong shape: a one-line `text` of up to 1000 characters, and `afterMinutes` 1 to 1440. */
function parseContinuation(raw: unknown): Continuation | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => key !== 'text' && key !== 'afterMinutes')) return null
  const { text, afterMinutes } = raw
  const isText = typeof text === 'string' && text.trim() !== '' && text.length <= 1000 && !/[\u0000-\u001f\u007f]/.test(text)
  if (!isText || !(afterMinutes === undefined || isWhole(afterMinutes, 1, 1440))) return null
  return { text: text.trim(), afterMinutes: (afterMinutes as number | undefined) ?? DEFAULT_CONTINUE_MINUTES }
}

/** What a key of a member's settings must be, and how it is said when it is not. */
type SpecRule = { readonly isValid: (value: unknown) => boolean; readonly expected: string }

const PATH_WORDS = 'an absolute path, or one that starts with ~/'
const SETTING_WORDS = 'letters, digits and . _ : - only, starting with a letter or digit'
const SPEC_RULES: Readonly<Record<Exclude<(typeof KEYS)[number], 'continuation'>, SpecRule>> = {
  dir: { isValid: isPath, expected: PATH_WORDS },
  configDir: { isValid: isPath, expected: PATH_WORDS },
  user: { isValid: (value) => typeof value === 'string' && OS_USER.test(value) && value !== 'root', expected: 'an account name of the machine (lower case letters, digits, _ and -; not root)' },
  cargoTarget: { isValid: (value) => value === false || isPath(value), expected: `false, or ${PATH_WORDS}` },
  brief: { isValid: isPath, expected: PATH_WORDS },
  handoff: { isValid: isPath, expected: PATH_WORDS },
  product: { isValid: (value) => PRODUCTS.includes(value as Product), expected: `one of ${PRODUCTS.join(', ')}` },
  model: { isValid: isSetting, expected: SETTING_WORDS },
  warningModel: { isValid: isSetting, expected: SETTING_WORDS },
  effort: { isValid: isSetting, expected: SETTING_WORDS },
  permissions: { isValid: (value) => PERMISSIONS.includes(value as Permissions), expected: `one of ${PERMISSIONS.join(', ')}` },
  sandbox: { isValid: (value) => SANDBOXES.includes(value as Sandbox), expected: `one of ${SANDBOXES.join(', ')}` },
  startupSeconds: { isValid: (value) => isWhole(value, 5, 600), expected: 'a whole number from 5 to 600' },
  startupRetries: { isValid: (value) => isWhole(value, 0, 5), expected: 'a whole number from 0 to 5' },
  trustDirectory: { isValid: (value) => typeof value === 'boolean', expected: 'true or false' },
}

/** A value as it is quoted in a message: short, and not more than the line it is on. */
const shown = (value: unknown): string => {
  const text = JSON.stringify(value) ?? 'undefined'
  return text.length > 40 ? `${text.slice(0, 37)}...` : text
}

/**
 * What is wrong with one member's settings (or the defaults), one sentence for each key: which key, what it must be, and what it is. `path` says where it is
 * (`launch.members.Alice`). Empty when the settings are valid. A key that is not known is wrong too, since a misspelled key would otherwise be ignored.
 */
export function specProblems(raw: unknown, path: string): readonly string[] {
  if (!isObject(raw)) return [`${path} must be an object of settings (it is ${shown(raw)})`]
  const unknown = Object.keys(raw).filter((key) => !(KEYS as readonly string[]).includes(key)).map((key) => `${path}.${key} is not a known key (known: ${KEYS.join(', ')})`)
  const wrong = Object.entries(SPEC_RULES).flatMap(([key, rule]) => (raw[key] === undefined || rule.isValid(raw[key]) ? [] : [`${path}.${key} must be ${rule.expected} (it is ${shown(raw[key])})`]))
  const { continuation, product } = raw
  if (continuation === undefined) return [...unknown, ...wrong]
  const shape = parseContinuation(continuation) === null ? [`${path}.continuation must be an object with a one-line "text" (up to 1000 characters) and, optionally, "afterMinutes" (1 to 1440)`] : []
  const forCodex = product === 'codex' ? [] : [`${path}.continuation is only for product codex (${product === undefined ? 'product is not set on this entry' : `product is ${shown(product)}`}; set "product": "codex" on the same entry, or remove continuation)`]
  return [...unknown, ...wrong, ...shape, ...forCodex]
}

/** One member's settings, or null when a value is of the wrong shape or a key is not known (a misspelled key would otherwise be ignored). */
function parseSpec(raw: unknown): MemberSpec | null {
  if (specProblems(raw, '').length > 0 || !isObject(raw)) return null
  // The values are checked by specProblems above; here they are only given their types.
  const { dir, brief, handoff, model, effort, configDir, warningModel, user } = raw as Readonly<Record<'dir' | 'brief' | 'handoff' | 'model' | 'effort' | 'configDir' | 'warningModel' | 'user', string | undefined>>
  const { product, permissions, sandbox, startupSeconds, startupRetries, trustDirectory, continuation, cargoTarget } = raw
  const parsedContinuation = continuation === undefined ? undefined : parseContinuation(continuation)
  return { ...(dir === undefined ? {} : { dir }), ...(brief === undefined ? {} : { brief }), ...(handoff === undefined ? {} : { handoff }), ...(product === undefined ? {} : { product: product as Product }), ...(model === undefined ? {} : { model }), ...(warningModel === undefined ? {} : { warningModel }), ...(effort === undefined ? {} : { effort }), ...(permissions === undefined ? {} : { permissions: permissions as Permissions }), ...(sandbox === undefined ? {} : { sandbox: sandbox as Sandbox }), ...(configDir === undefined ? {} : { configDir }), ...(user === undefined ? {} : { user }), ...(cargoTarget === undefined ? {} : { cargoTarget: cargoTarget as string | false }), ...(startupSeconds === undefined ? {} : { startupSeconds: startupSeconds as number }), ...(startupRetries === undefined ? {} : { startupRetries: startupRetries as number }), ...(trustDirectory === undefined ? {} : { trustDirectory: trustDirectory as boolean }), ...(parsedContinuation === undefined || parsedContinuation === null ? {} : { continuation: parsedContinuation }) }
}

/** Agency's rule for an org or a team id. */
const AGENCY_ID = /^[a-z0-9][a-z0-9-]{0,39}$/

function parseMcp(raw: unknown): McpConfig | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => key !== 'org' && key !== 'team' && key !== 'command' && key !== 'timeline')) return null
  const { org, team, command, timeline } = raw
  if (typeof org !== 'string' || !AGENCY_ID.test(org) || typeof team !== 'string' || !AGENCY_ID.test(team)) return null
  if (command !== undefined && !(typeof command === 'string' && (isPath(command) || WORD.test(command)))) return null
  if (timeline !== undefined && typeof timeline !== 'boolean') return null
  return { org, team, command: command ?? DEFAULT_MCP_COMMAND, ...(timeline === true ? { timeline: true as const } : {}) }
}

function parseFunding(raw: unknown): FundingConfig | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => key !== 'command' && key !== 'dir' && key !== 'autoMove')) return null
  const { command, dir, autoMove } = raw
  if (!Array.isArray(command) || command.length === 0 || !command.every((word) => typeof word === 'string' && word !== '') || !isPath(command[0])) return null
  if (dir !== undefined && !isPath(dir)) return null
  if (autoMove !== undefined && typeof autoMove !== 'boolean') return null
  return { command: command as readonly string[], ...(dir === undefined ? {} : { dir }), ...(autoMove === undefined ? {} : { autoMove }) }
}

/** Something wrong in the `launch` section: a sentence that names the key, and the member it is on (when it is on one; that member is then left out). */
export type LaunchProblem = { readonly text: string; readonly member?: string }

export type LaunchRead = { readonly launch: LaunchConfig | undefined; readonly problems: readonly LaunchProblem[] }

const MCP_WORDS = 'it takes only org and team (lowercase letters, digits and -, up to 40, starting with a letter or digit), command (a word, or an absolute path) and timeline (true or false)'
const FUNDING_WORDS = 'it takes only command (a list of words, the first an absolute path), dir (an absolute path) and autoMove (true or false)'
const BUDGET_WORDS = 'it takes only command (a list of words, the first an absolute path), org and team (lowercase letters, digits and -), dir (an absolute path) and warningModel'

/**
 * Reads the `launch` section and says everything that is wrong with it. A member whose settings are wrong is left out and the others stay, so that their windows,
 * holds, and continuation keep working; a feature (`mcp`, `funding`, `budget`) that is wrong is off, as when it is absent. What the others depend on (the
 * tmux session, the member names, the defaults, the windows to ignore) being wrong leaves no section at all. Nothing is ignored without a sentence for it.
 */
export function readLaunch(raw: unknown): LaunchRead {
  if (raw === undefined) return { launch: undefined, problems: [] }
  if (!isObject(raw)) return { launch: undefined, problems: [{ text: `launch must be an object (it is ${shown(raw)})` }] }
  const { tmuxSession, defaults, members, ignoreWindows, funding, budget, mcp, ticket, ticketAgent } = raw
  const fatal: readonly string[] = [
    ...(typeof tmuxSession === 'string' && WORD.test(tmuxSession) ? [] : [`launch.tmuxSession must be a name for tmux: letters, digits and . _ - only, no spaces or colons (it is ${shown(tmuxSession)})`]),
    ...(isObject(members) ? Object.keys(members).filter((name) => !NAME.test(name)).map((name) => `launch.members has a name that is not allowed: ${shown(name)} (letters, digits, spaces and . _ -)`) : [`launch.members must be an object of member names to settings (it is ${shown(members)})`]),
    ...(defaults === undefined ? [] : specProblems(defaults, 'launch.defaults')),
    ...(ignoreWindows === undefined || (Array.isArray(ignoreWindows) && ignoreWindows.every((one) => typeof one === 'string')) ? [] : [`launch.ignoreWindows must be a list of window names (it is ${shown(ignoreWindows)})`]),
  ]
  const entries = isObject(members) ? Object.entries(members) : []
  const memberProblems = entries.flatMap(([name, spec]) => specProblems(spec, `launch.members.${name}`).map((text): LaunchProblem => ({ text, member: name })))
  const features: readonly (readonly [string, unknown, unknown, string])[] = [['mcp', mcp, mcp === undefined ? undefined : parseMcp(mcp), MCP_WORDS], ['funding', funding, funding === undefined ? undefined : parseFunding(funding), FUNDING_WORDS], ['budget', budget, budget === undefined ? undefined : parseBudget(budget), BUDGET_WORDS], ['ticket', ticket, ticket === undefined ? undefined : parseTicket(ticket), TICKET_WORDS]]
  const featureProblems = features.filter(([, value, parsed]) => value !== undefined && parsed === null).map(([name, value, , words]): LaunchProblem => ({ text: `launch.${name} is not valid, so it is off: ${words} (it is ${shown(value)})` }))
  const isAgentName = typeof ticketAgent === 'string' && AGENT.test(ticketAgent)
  const agentProblems = ticketAgent === undefined || isAgentName ? [] : [{ text: `launch.ticketAgent is not valid, so it is off: it is a name (letters, digits and . _ -, starting with a letter or digit) (it is ${shown(ticketAgent)})` }]
  const problems = [...fatal.map((text): LaunchProblem => ({ text })), ...memberProblems, ...featureProblems, ...agentProblems]
  if (fatal.length > 0) return { launch: undefined, problems }
  const left = new Set(memberProblems.map((problem) => problem.member))
  const kept = entries.filter(([name]) => !left.has(name)).map(([name, spec]) => [name, parseSpec(spec) as MemberSpec] as const)
  const [parsedMcp, parsedFunding, parsedBudget, parsedTicket] = features.map(([, , parsed]) => parsed)
  return {
    launch: {
      ...(parsedMcp === undefined || parsedMcp === null ? {} : { mcp: parsedMcp as McpConfig }),
      ...(parsedFunding === undefined || parsedFunding === null ? {} : { funding: parsedFunding as FundingConfig }),
      ...(parsedBudget === undefined || parsedBudget === null ? {} : { budget: parsedBudget as BudgetConfig }),
      ...(parsedTicket === undefined || parsedTicket === null ? {} : { ticket: parsedTicket as TicketConfig }),
      ...(isAgentName ? { ticketAgent: ticketAgent as string } : {}),
      tmuxSession: tmuxSession as string,
      defaults: defaults === undefined ? {} : (parseSpec(defaults) as MemberSpec),
      members: Object.fromEntries(kept),
      ignoreWindows: (ignoreWindows as readonly string[] | undefined) ?? [],
    },
    problems,
  }
}

/** The `launch` section alone (see `readLaunch`, which also says what is wrong with it). */
export const parseLaunch = (raw: unknown): LaunchConfig | undefined => readLaunch(raw).launch
