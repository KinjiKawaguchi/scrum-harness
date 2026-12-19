import { readFileSync, statSync } from 'node:fs'
import type { Config } from '../config.ts'
import { expandHome } from '../paths.ts'
import type { LaunchPlan, ProductLauncher } from '../ports/index.ts'
import { withMessageRules } from '../talk/rules.ts'
import type { MemberSpec, Product } from './config.ts'
import { handoffLine, withLeadRules } from './lead-brief.ts'
import { mcpServerOf } from './mcp.ts'

export type Planned = { readonly plan: LaunchPlan; readonly brief: string; readonly spec: MemberSpec } | { readonly problem: string }

/** What a member's settings come to: the defaults, then the member's own. */
export function specOf(config: Config, name: string): MemberSpec {
  return { ...config.launch?.defaults, ...config.launch?.members[name] }
}

/**
 * What a ticket session's settings come to: the defaults, then the launch entry of the member it works for (`--as`, or the member a record kept) when that
 * member has one, then an entry of the session's own name. The member's entry carries its product, model, effort and funding, so that a Codex member's ticket
 * runs on Codex; a member with no entry, or none named, leaves the defaults.
 */
export function ticketSpecOf(config: Config, name: string, member: string | undefined): MemberSpec {
  return { ...config.launch?.defaults, ...(member === undefined ? {} : config.launch?.members[member]), ...config.launch?.members[name] }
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
  readonly ticket?: { readonly dir: string; readonly message: string; readonly agent: string; /** The member the session works for: its launch entry gives the session's product and settings (`ticketSpecOf`) */ readonly member?: string; readonly denied?: readonly string[]; /** What the team sets for its sessions (see `launch.ticket.env`): under the account's and the harness's own variables */ readonly env?: Readonly<Record<string, string>> }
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
  const mcp = mcpServerOf(config, ticket?.agent ?? name)
  const argv = launchers[spec.product ?? 'claude-code']({ name, spec, brief, ...(resume === undefined ? {} : { resume: resume.sessionId }), ...(mcp === null ? {} : { mcp }), ...(ticket?.denied === undefined ? {} : { denied: ticket.denied }) })
  const env = {
    ...(ticket?.env ?? {}),
    SCRUM_STATE_DIR: stateDir,
    SCRUM_NAME: name,
    // The account the node picked, unless the member is pinned to its own configuration directory.
    ...pickedEnv,
    ...(spec.configDir === undefined ? {} : { CLAUDE_CONFIG_DIR: expandHome(spec.configDir) }),
    ...(path === undefined ? {} : { PATH: path }),
  }
  return { plan: { name, dir, env, argv }, brief, spec }
}
