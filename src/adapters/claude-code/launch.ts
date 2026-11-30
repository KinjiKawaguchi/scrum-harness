import type { McpServer, ProductLauncher } from '../../ports/launcher.ts'

/**
 * `--mcp-config <json>`: the node's MCP server for this member, given at the start so that nothing is written to the user's or the project's configuration.
 * The option takes a list of files, so what follows it must be an option and never the brief: it goes first, before `-n`.
 */
const mcpArguments = (mcp: McpServer | undefined): readonly string[] => (mcp === undefined ? [] : ['--mcp-config', JSON.stringify({ mcpServers: { agency: { command: mcp.command, args: mcp.args } } })])

/**
 * `claude [--mcp-config <json>] -n <name> [--resume <session>] --model <model> --effort <level> "<brief>"`. Permission prompts are on unless the member says `permissions: "skip"`,
 * which is the only way `--dangerously-skip-permissions` is passed.
 */
export const claudeCodeLauncher: ProductLauncher = ({ name, spec, brief, resume, mcp }) => [
  'claude',
  ...(spec.permissions === 'skip' ? ['--dangerously-skip-permissions'] : []),
  ...mcpArguments(mcp),
  '-n',
  name,
  ...(resume === undefined ? [] : ['--resume', resume]),
  ...(spec.model === undefined ? [] : ['--model', spec.model]),
  ...(spec.effort === undefined ? [] : ['--effort', spec.effort]),
  ...(brief === '' ? [] : [brief]),
]
