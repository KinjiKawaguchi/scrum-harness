import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import { mcpServerOf } from '../members/mcp.ts'
import { expandHome } from '../paths.ts'

/** Where `agency agent-key new` is asked to keep a Worker's key when the machine's `keys.dir` says nothing else. */
export const DEFAULT_KEY_DIR = join('.local', 'share', 'agency', 'agent-keys')

/** What a ticket session's tools do not reach: the folders that hold Workers' key files, and the command the launch configuration starts the node's MCP server with. */
export type KeyScope = { readonly dirs: readonly string[]; readonly launchers: readonly string[] }

/** The folders of key files: the usual one under the home folder and each one the machines of `launch.ticket` name. */
export function keyScopeOf(config: Config, home: string = homedir()): KeyScope {
  const machines = Object.values(config.launch?.ticket?.machines ?? {})
  const dirs = [join(home, DEFAULT_KEY_DIR), ...machines.flatMap((machine) => (machine.keys === undefined ? [] : [expandHome(machine.keys.dir)]))]
  const agent = config.launch?.ticket?.agent
  const server = agent === undefined ? null : mcpServerOf(config, agent)
  return { dirs: [...new Set(dirs)], launchers: server === null ? [] : [server.command] }
}

/**
 * The tools a ticket session is started without (`--disallowedTools`): reading or changing a key file, and the `agency` commands that make, grant or use a key.
 * A rule with `//` in front is an absolute path. The hook (hooks/key-guard.ts) judges what these rules cannot say.
 */
export const deniedToolsOf = (scope: KeyScope): readonly string[] => [
  ...scope.dirs.flatMap((dir) => [`Read(/${dir}/**)`, `Edit(/${dir}/**)`]),
  'Bash(agency agent-key:*)',
  'Bash(agency mcp:*)',
]
