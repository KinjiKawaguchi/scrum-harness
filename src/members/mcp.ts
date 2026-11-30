import type { Config } from '../config.ts'
import { teamNamesOf } from '../config.ts'
import { expandHome } from '../paths.ts'
import type { McpServer } from '../ports/launcher.ts'
import type { Product } from './config.ts'

/** The name the node's MCP server has in a session's configuration. */
export const MCP_SERVER_NAME = 'agency'

/** A word for a shell line: left alone when it is plain, otherwise in single quotes. */
const shellWord = (word: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`)

/** A TOML basic string. JSON's string syntax is valid TOML for what is written here (the escapes are the same). */
const tomlString = (value: string): string => JSON.stringify(value)

/** The value of `-c` that gives a Codex session the server: `mcp_servers.agency={command="...",args=[...]}`, for that session only. */
export const codexSetting = (server: McpServer): string => `mcp_servers.${MCP_SERVER_NAME}={command=${tomlString(server.command)},args=[${server.args.map(tomlString).join(',')}]}`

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
 * `scrum member mcp <name>`: the one line a session that `scrum member start` did not start (a lead's) uses to get the same entry. It writes nothing itself.
 * A Claude Code line adds the entry for the directory it is run in (`--scope local`, kept in the user's Claude Code configuration, so it stays until removed with
 * `claude mcp remove agency`). A Codex line is the flag that gives one session the entry when it is started: Codex's own `mcp add` would keep a server with one
 * member's name in `~/.codex` for every session.
 */
export function mcpAddCommand(config: Config, name: string, product: Product): string {
  if (!teamNamesOf(config).includes(name)) return `no such member or lead in this team: ${name}`
  const server = mcpServerOf(config, name)
  if (server === null) return 'launch.mcp is not set in the configuration, so there is no MCP entry to add'
  if (product === 'codex') return `codex -c ${shellWord(codexSetting(server))}`
  return `claude mcp add --scope local ${MCP_SERVER_NAME} -- ${[server.command, ...server.args].map(shellWord).join(' ')}`
}
