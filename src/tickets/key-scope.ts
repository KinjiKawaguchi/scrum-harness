import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import type { KeptPaths } from '../ports/launcher.ts'
import { mcpServerOf } from '../members/mcp.ts'
import { expandHome } from '../paths.ts'

/** Where `agency agent-key new` is asked to keep a Worker's key when the machine's `keys.dir` says nothing else. */
export const DEFAULT_KEY_DIR = join('.local', 'share', 'agency', 'agent-keys')

/** What a ticket session's tools do not reach: the folders that hold Workers' key files, and the command the launch configuration starts the node's MCP server with. */
export type KeyScope = {
  readonly dirs: readonly string[]
  readonly launchers: readonly string[]
  /** Only the paths are judged, not the `agency` commands that make or use a Worker's key: a member's session is kept from the merge train's key and from nothing else of this */
  readonly isPathsOnly?: boolean
}

/** The folders the `mergeNotice` section says hold the key the merge train comments with, as paths. */
export const noticeKeyDirsOf = (config: Config): readonly string[] => (config.mergeNotice?.keyDirs ?? []).map(expandHome)

/** The folders of key files: the usual one under the home folder, each one the machines of `launch.ticket` name, and the merge train's. */
export function keyScopeOf(config: Config, home: string = homedir()): KeyScope {
  const machines = Object.values(config.launch?.ticket?.machines ?? {})
  const dirs = [join(home, DEFAULT_KEY_DIR), ...machines.flatMap((machine) => (machine.keys === undefined ? [] : [expandHome(machine.keys.dir)])), ...noticeKeyDirsOf(config)]
  const agent = config.launch?.ticket?.agent
  const server = agent === undefined ? null : mcpServerOf(config, agent)
  return { dirs: [...new Set(dirs)], launchers: server === null ? [] : [server.command] }
}

/** What a member's session is kept from for the merge train's key, or null when the team names no folder for it. */
export function noticeKeyScopeOf(config: Config): KeyScope | null {
  const dirs = noticeKeyDirsOf(config)
  return dirs.length === 0 ? null : { dirs, launchers: [], isPathsOnly: true }
}

/**
 * Whether any session of the team is kept from a folder of keys: a ticket session always is, and a member is when `mergeNotice` names one. The guard is then asked about every call: a line can reach a folder
 * without a word that says so (`grep -r x`, `cp -r .. out`).
 */
export const guardsKeyFolders = (config: Config): boolean => config.launch?.ticket !== undefined || noticeKeyDirsOf(config).length > 0

/**
 * The tools a ticket session is started without (`--disallowedTools`): reading or changing a key file, the `agency` commands that make, grant or use a key, and,
 * given the state directory, changing the harness's message store (`talk/`, which keeps the org definition) or its cache (`cache/`, which keeps the session
 * records the org chart is told). A rule with `//` in front is an absolute path. The hooks (hooks/key-guard.ts, hooks/self-guard.ts) judge what these rules cannot say.
 */
export const deniedToolsOf = (scope: KeyScope, stateDir?: string, projectFiles: readonly string[] = []): readonly string[] => [
  ...scope.dirs.flatMap((dir) => [`Read(/${dir}/**)`, `Edit(/${dir}/**)`]),
  ...(stateDir === undefined ? [] : ['talk', 'cache'].map((name) => `Edit(/${join(stateDir, name)}/**)`)),
  ...projectFiles.flatMap((file) => [`Edit(/${file})`, `Edit(/${file}/**)`]),
  'Bash(agency agent-key:*)',
  'Bash(agency mcp:*)',
]

/** The same limits as `deniedToolsOf` says them in paths: the key folders are out of reach, and the harness's message store and cache can be read and not changed. */
export const keptPathsOf = (scope: KeyScope, stateDir?: string, projectFiles: readonly string[] = []): KeptPaths => ({
  hidden: scope.dirs,
  readOnly: [...(stateDir === undefined ? [] : ['talk', 'cache'].map((name) => join(stateDir, name))), ...projectFiles],
})

/**
 * What of a worktree makes a session run code the next time it starts there: the project's Claude Code folder (settings with hooks and MCP servers, commands,
 * agents), Codex's project folder (configuration and hooks, which a ticket session trusts, `--dangerously-bypass-hook-trust`), and the project's MCP servers.
 * The folders are kept as folders, whether or not they exist yet: a session that cannot write the settings file could still make the folder elsewhere and move
 * it into place. A session that changes one of them runs its own code at its next start, outside the limits this session was given, so a ticket session is
 * kept from changing them; a change to them is a person's, made outside a ticket session.
 */
export const PROJECT_HOOK_NAMES: readonly string[] = ['.claude', '.codex', '.mcp.json']
export const projectHookFilesOf = (worktree: string): readonly string[] => PROJECT_HOOK_NAMES.map((name) => join(worktree, name))
