import type { Config } from '../config.ts'
import { teamNamesOf } from '../config.ts'
import { expandHome } from '../paths.ts'
import type { McpServer } from '../ports/launcher.ts'
import type { Product } from './config.ts'

/** The name the node's MCP server has in a session's configuration. */
export const MCP_SERVER_NAME = 'agency'

/** A word for a shell line: left alone when it is plain, otherwise in single quotes. */
const shellWord = (word: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`)

/**
 * The node's MCP server for one member, or null when the team has none configured. `--as` is the member's own name (the name the harness knows it by), so a
 * member is never started with another's.
 */
export function mcpServerOf(config: Config, name: string): McpServer | null {
  const mcp = config.launch?.mcp
  if (mcp === undefined) return null
  return { command: expandHome(mcp.command), args: ['mcp', '--org', mcp.org, '--team', mcp.team, '--as', name] }
}

/**
 * `scrum member mcp <name>`: the one line a session that was not started by `scrum member start` (a lead's) runs, from its own working directory, to add the
 * same entry to itself. It writes nothing itself.
 */
export function mcpAddCommand(config: Config, name: string, product: Product): string {
  if (!teamNamesOf(config).includes(name)) return `no such member or lead in this team: ${name}`
  const server = mcpServerOf(config, name)
  if (server === null) return 'launch.mcp is not set in the configuration, so there is no MCP entry to add'
  const entry = [server.command, ...server.args].map(shellWord).join(' ')
  return product === 'codex' ? `codex mcp add ${MCP_SERVER_NAME} -- ${entry}` : `claude mcp add --scope local ${MCP_SERVER_NAME} -- ${entry}`
}
