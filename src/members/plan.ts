import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import { expandHome } from '../paths.ts'
import type { LaunchPlan, ProductLauncher } from '../ports/index.ts'
import type { KeptPaths } from '../ports/launcher.ts'
import { withMessageRules } from '../talk/rules.ts'
import { roleOf } from '../team/identity.ts'
import type { MemberSpec, Product } from './config.ts'
import { handoffLine, withLeadRules } from './lead-brief.ts'
import { mcpServerOf } from './mcp.ts'

export type Planned = { readonly plan: LaunchPlan; readonly brief: string; readonly spec: MemberSpec } | { readonly problem: string }

/** What a member's settings come to: the defaults, then the member's own. */
export function specOf(config: Config, name: string): MemberSpec {
  return { ...config.launch?.defaults, ...config.launch?.members[name] }
}

/** How far a session is trusted (`permissions`, `sandbox`): a ticket session takes it from its own entry only, never from the defaults or a member. */
function withoutTrust({ permissions: _permissions, sandbox: _sandbox, ...rest }: MemberSpec): MemberSpec {
  return rest
}

/** What a ticket session takes from the launch entry of the member it works for: what it runs on and under which login, never how far it is trusted. */
const INHERITED_FROM_MEMBER = ['product', 'model', 'warningModel', 'effort', 'configDir'] as const

function inheritedFrom(member: MemberSpec | undefined): MemberSpec {
  if (member === undefined) return {}
  return Object.fromEntries(INHERITED_FROM_MEMBER.filter((key) => member[key] !== undefined).map((key) => [key, member[key]]))
}

/**
 * What a ticket session's settings come to: the defaults, then what it takes of the launch entry of the member it works for (`--as`, or the member a record
 * kept), then an entry of the session's own name. From the member it takes only `product`, `model`, `warningModel`, `effort` and `configDir`, so that a Codex
 * member's ticket runs on Codex under the member's login; `permissions` and `sandbox` stay the member's own, and the defaults' are not taken either, since a member or a team that runs without permission
 * prompts is not a reason for a session that works on a ticket's words to do so; only an entry of the session's own name sets them. A member with no entry, or none named, leaves the defaults.
 */
export function ticketSpecOf(config: Config, name: string, member: string | undefined): MemberSpec {
  return { ...(config.launch?.defaults === undefined ? {} : withoutTrust(config.launch.defaults)), ...(member === undefined ? {} : inheritedFrom(config.launch?.members[member])), ...config.launch?.members[name] }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The brief a member starts with: the text of its file, or nothing when none is configured. Null when the file cannot be read. */
function briefOf(spec: MemberSpec): string | null {
  if (spec.brief === undefined) return ''
  try {
    return readFileSync(expandHome(spec.brief), 'utf8').trim()
  } catch {
    return null
  }
}

/** A Codex session that runs without its sandbox cannot be kept from the key folders by the sandbox, so it is not started. */
function unkeptReason(name: string, spec: MemberSpec, kept: KeptPaths | undefined): string | null {
  const isKept = kept !== undefined && kept.hidden.length + kept.readOnly.length > 0
  return isKept && spec.product === 'codex' && spec.permissions === 'skip' ? `${name} has permissions "skip" on Codex, which runs without the sandbox that keeps a ticket session from the Workers' keys` : null
}

export type PlanOptions = {
  /** The account the node picked: what to set for the session */
  readonly pickedEnv?: Readonly<Record<string, string>>
  /** The model to start on instead of the member's own (the cheaper one while the weekly budget is at its warning) */
  readonly model?: string
  /** Continue a session instead of starting a new conversation, with `note` as the first message (not the member's brief) */
  readonly resume?: { readonly sessionId: string; readonly note: string }
  /**
   * A session made for one ticket: it runs in its own worktree (`dir`), which the harness made, so that folder's trust question is answered; its first message is
   * `message` (the ticket), and no member's brief or handoff is carried over; the node's MCP server is the one of the unit's worker identity `agent`.
   */
  readonly ticket?: { readonly dir: string; readonly message: string; readonly agent: string; /** The member the session works for: its launch entry gives the session's product and settings (`ticketSpecOf`) */ readonly member?: string; readonly denied?: readonly string[]; /** The same limits as paths, for a product whose rules name no tools (`LaunchRequest.kept`) */ readonly kept?: KeptPaths; /** What the team sets for its sessions (see `launch.ticket.env`): under the account's and the harness's own variables */ readonly env?: Readonly<Record<string, string>>; /** The operating-system user the session runs as: it runs in that user's home under that user's own login, so the account the node picked and the harness's PATH are not carried over */ readonly user?: string }
}

/**
 * The environment of a member's Rust builds: one target directory for all its branches, and no incremental data, which would add to the disk a branch's build
 * takes. A member of its own user, and a ticket session, builds under its own account or in its own worktree, where a folder of the harness's user is not its to write.
 */
function cargoEnv(setting: string | false | undefined, fallback: string, applies: boolean): Readonly<Record<string, string>> {
  if (!applies || setting === false) return {}
  return { CARGO_TARGET_DIR: setting === undefined ? fallback : expandHome(setting), CARGO_INCREMENTAL: '0' }
}

/**
 * A timeline's steps come from the session's task list. Claude Code gives the tools of that list (`TaskCreate`, `TaskUpdate`) to a session of a newer model only
 * when it is asked to, so a session whose timeline is sent (the lead's or a member's) asks for them.
 */
function taskToolsEnv(config: Config, name: string, spec: MemberSpec): Readonly<Record<string, string>> {
  const role = roleOf(name, config)
  const isAsked = (role === 'techlead' || role === 'member') && config.launch?.mcp?.timeline === true && (spec.product ?? 'claude-code') === 'claude-code'
  return isAsked ? { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' } : {}
}

/**
 * The plan to start one member: where, with what environment, and the command line of its product. The environment is what the member's hooks and
 * sessions need to report to this team (`SCRUM_STATE_DIR`, `SCRUM_NAME`), the Claude Code configuration directory when the member has one, and this
 * process's PATH, because a terminal multiplexer's server may have a shorter one that lacks `gh`.
 */
export function planMember(config: Config, name: string, stateDir: string, path: string | undefined, launchers: Readonly<Record<Product, ProductLauncher>>, options: PlanOptions = {}): Planned {
  const { pickedEnv = {}, resume, model, ticket } = options
  const spec = { ...(ticket === undefined ? specOf(config, name) : ticketSpecOf(config, name, ticket.member)), ...(model === undefined ? {} : { model }), ...(ticket === undefined ? {} : { dir: ticket.dir, trustDirectory: true }) }
  if (spec.dir === undefined) return { problem: `${name} has no directory: set launch.members.${name}.dir (or launch.defaults.dir)` }
  const dir = expandHome(spec.dir)
  if (!isDirectory(dir)) return { problem: `the directory of ${name} does not exist: ${dir}` }
  const written = ticket !== undefined ? ticket.message : resume === undefined ? briefOf(spec) : resume.note
  if (written === null) return { problem: `the brief of ${name} cannot be read: ${spec.brief}` }
  const handoff = ticket === undefined ? handoffLine(spec) : ''
  const brief = withLeadRules(config, name, withMessageRules(config, [handoff, written].filter((part) => part !== '').join('\n\n')))
  const unkept = ticket === undefined ? null : unkeptReason(name, spec, ticket.kept)
  if (unkept !== null) return { problem: unkept }
  const mcp = mcpServerOf(config, ticket?.agent ?? name)
  // The server's command and its key are the harness user's: run under another user it would reach for files that user cannot read, or use the wrong key.
  if (ticket === undefined && spec.user !== undefined && mcp !== null) return { problem: `${name} runs as the user ${spec.user}, and launch.mcp does not reach a session of another user yet: remove launch.mcp, or drop user from launch.members.${name}` }
  const argv = launchers[spec.product ?? 'claude-code']({ name, spec, brief, ...(resume === undefined ? {} : { resume: resume.sessionId }), ...(mcp === null ? {} : { mcp }), ...(ticket?.denied === undefined ? {} : { denied: ticket.denied }), ...(ticket?.kept === undefined ? {} : { kept: ticket.kept }) })
  // A ticket session runs as the user its machine names; a member, as the user its own entry names.
  const user = ticket === undefined ? spec.user : ticket.user
  const env = {
    ...(ticket?.env ?? {}),
    SCRUM_STATE_DIR: stateDir,
    SCRUM_NAME: name,
    ...(ticket === undefined ? taskToolsEnv(config, name, spec) : {}),
    ...cargoEnv(spec.cargoTarget, join(stateDir, 'cargo-target', name), ticket === undefined && user === undefined),
    // What a user's session reports goes to a folder of its own, which the harness's user reads as data and writes nothing in.
    ...(user === undefined ? {} : { SCRUM_DROP_DIR: join(stateDir, 'drop') }),
    // The account the node picked, unless the member is pinned to its own configuration directory; a user's session has its own login in its own home.
    ...(user === undefined ? pickedEnv : {}),
    ...(spec.configDir === undefined || user !== undefined ? {} : { CLAUDE_CONFIG_DIR: expandHome(spec.configDir) }),
    ...(path === undefined || user !== undefined ? {} : { PATH: path }),
  }
  return { plan: { name, dir, env, argv, ...(user === undefined ? {} : { asUser: user }) }, brief, spec }
}
