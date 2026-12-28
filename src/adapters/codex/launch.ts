import { fileURLToPath } from 'node:url'
import { codexSetting } from '../../members/mcp.ts'
import type { KeptPaths, McpServer, ProductLauncher } from '../../ports/launcher.ts'
import { CODEX, HOOKS_ON } from './hooks-on.ts'

/** The hooks a Codex member runs, with the time each may take (seconds). The same events and limits as the hooks of a Claude Code member. */
const HOOKS: readonly (readonly [string, number])[] = [
  ['SessionStart', 30],
  ['UserPromptSubmit', 15],
  ['PreToolUse', 10],
  ['PostToolUse', 30],
  ['Stop', 15],
  ['SessionEnd', 10],
]

const SCRUM = fileURLToPath(new URL('../../../bin/scrum', import.meta.url))

/** A word for a shell line: left alone when it is plain, otherwise in single quotes. */
const shellWord = (word: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`)

/** A TOML basic string. JSON's string syntax is valid TOML for what is written here (the escapes are the same). */
const tomlString = (value: string): string => JSON.stringify(value)

/**
 * What `PreToolUse` is given beside the other hooks, so that a call the guard gives no answer for is refused: `onFailure` is the setting of Codex for a hook that fails, as Claude Code has one.
 * The ending of the command refuses by itself as well, with a sentence that Codex shows the member, so the refusal does not rest on the setting alone.
 */
const BLOCK_ON_FAILURE = ',onFailure="block"'
const OR_REFUSE = " || { echo 'scrum-harness: the guard did not answer, so the call is refused' >&2; exit 2; }"

/**
 * `-c hooks.<Event>=[{hooks=[{type="command",command="<scrum> hook <Event>",timeout=<n>}]}]`: a hook given at the start of the session, so nothing is
 * written under `~/.codex`. With no matcher it sees every tool call. Codex gives its hooks the same event names and input as Claude Code, and the
 * environment of the member (`SCRUM_STATE_DIR`, `SCRUM_NAME`) reaches them.
 */
function hookArguments(scrum: string): readonly string[] {
  return HOOKS.flatMap(([event, seconds]) => {
    const [ending, setting] = event === 'PreToolUse' ? [OR_REFUSE, BLOCK_ON_FAILURE] : ['', '']
    return ['-c', `hooks.${event}=[{hooks=[{type="command",command=${tomlString(`${shellWord(scrum)} hook ${event}${ending}`)},timeout=${seconds}${setting}}]}]`]
  })
}

/**
 * `-c hooks.state={"<name of the hook>"={enabled=true},...}`: a settings file can hold a switch for one hook by its name, so each hook given here is said to be on.
 * Codex names a hook after the place it comes from, its event, and its place in the list there. A table, since the dotted form of `-c` takes no name with a `/`.
 */
const EACH_HOOK_ON = ['-c', `hooks.state={${HOOKS.map(([event]) => `${tomlString(`/<session-flags>/config.toml:${event.replace(/(?!^)[A-Z]/g, '_$&').toLowerCase()}:0:0`)}={enabled=true}`).join(',')}}`] as const

/** `-c mcp_servers.agency={command=...,args=[...]}`: the node's MCP server for this member, given at the start, so nothing is written under `~/.codex`. */
const mcpArguments = (mcp: McpServer | undefined): readonly string[] => (mcp === undefined ? [] : ['-c', codexSetting(mcp)])

/**
 * A member's commands run without a terminal. Codex opens the input of a command only with one, and a hook judges a command when it starts, so a member gives a command all its
 * input in the call that starts it (a here-document, a pipe, a file). `--disable` and not `-c`: a Codex that does not know the feature then ends instead of starting the member.
 */
const NO_TERMINAL = ['--disable', 'unified_exec_tty'] as const

/** The name of the permission profile a session with kept paths runs under. */
const KEPT_PROFILE = 'scrum-ticket'

/**
 * The permission profile that keeps a session from paths: the workspace profile, with each hidden path out of reach (`none`) and each read-only path readable
 * and not writable. It is the session's `default_permissions`, so it takes the place of the user's own sandbox setting. Given as a TOML inline table by `-c`,
 * since a path is a key there and the dotted form of `-c` does not take one with a `/` in it.
 */
function keptArguments(kept: KeptPaths | undefined): readonly string[] {
  if (kept === undefined || kept.hidden.length + kept.readOnly.length === 0) return []
  const entry = (access: string) => (path: string) => `${tomlString(path)}=${tomlString(access)}`
  const filesystem = [...kept.hidden.map(entry('none')), ...kept.readOnly.map(entry('read'))].join(',')
  return ['-c', `default_permissions=${tomlString(KEPT_PROFILE)}`, '-c', `permissions.${KEPT_PROFILE}={extends=":workspace",filesystem={${filesystem}}}`]
}

/**
 * `codex [options] "<brief>"` with the harness's hooks passed by `-c`. Nobody can answer a hook trust prompt in a member's window, so the hooks are trusted
 * for the session (`--dangerously-bypass-hook-trust`); this also trusts any hook a project of the member defines. Approvals and the sandbox follow the
 * user's Codex configuration unless the member says `sandbox`, and `permissions: "skip"` is the only way `--dangerously-bypass-approvals-and-sandbox` is passed.
 * A session given `kept` paths runs under the permission profile that keeps it from them (`keptArguments`), and then `sandbox` is not passed: the profile is its sandbox.
 * A Codex session has no name flag: the member is known by `SCRUM_NAME`.
 */
export const codexLauncher: ProductLauncher = ({ spec, brief, mcp, kept }, scrum = SCRUM) => [
  CODEX,
  ...(spec.permissions === 'skip' ? ['--dangerously-bypass-approvals-and-sandbox'] : spec.sandbox === undefined || keptArguments(kept).length > 0 ? [] : ['-s', spec.sandbox]),
  ...keptArguments(kept),
  '--dangerously-bypass-hook-trust',
  ...HOOKS_ON,
  ...NO_TERMINAL,
  ...(spec.model === undefined ? [] : ['-m', spec.model]),
  ...(spec.effort === undefined ? [] : ['-c', `model_reasoning_effort=${tomlString(spec.effort)}`]),
  ...EACH_HOOK_ON,
  ...hookArguments(scrum),
  ...mcpArguments(mcp),
  ...(brief === '' ? [] : [brief]),
]
