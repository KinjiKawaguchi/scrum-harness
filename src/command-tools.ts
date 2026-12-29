/**
 * The built-in tools of Claude Code that run a command line in the shell of Bash, each with the hook matcher that covers it. This is the one list of them: the
 * installer registers the guard's hook by it, and the hooks read from it which tools are known to run a command line.
 *
 * Monitor has no matcher of its own: Claude Code (2.1.314 and later) runs a hook that is registered for Bash on the commands of Monitor too, and gives them to it
 * as calls of Bash. A tool that runs another language (PowerShell) does not belong here.
 */
export const COMMAND_TOOLS = [
  { name: 'Bash', matcher: 'Bash' },
  { name: 'Monitor', matcher: 'Bash' },
] as const

/** The matchers that cover every tool of the list, each once. */
export const COMMAND_MATCHERS: readonly string[] = [...new Set(COMMAND_TOOLS.map((tool) => tool.matcher))]

/**
 * Whether a text may stand in the matcher of a hook as one of its tools: a name, or a pattern of the letters of names and `*`. One that is no pattern by itself (`x**`)
 * would keep the whole matcher from reaching a tool.
 */
export function isToolPattern(text: string): boolean {
  if (!/^[\w.*-]+$/.test(text)) return false
  try {
    return new RegExp(text) instanceof RegExp
  } catch {
    return false
  }
}

/** Whether the tool is one that is known to run a command line. */
export const isCommandTool = (tool: unknown): boolean => COMMAND_TOOLS.some((one) => one.name === tool)

/**
 * The command that a call carries, or null when it carries none (a Monitor that watches a WebSocket). The guards judge it whatever the name of the tool, so this does
 * not ask for the name: the hook may be given the call of a tool that is not on the list, by a pattern of `hookTools`.
 */
export function commandOf(toolInput: unknown): string | null {
  const command = (toolInput as { command?: unknown } | null | undefined)?.command
  return typeof command === 'string' ? command : null
}

/** The tool Codex changes files with. Its `command` is no command line but the text of a patch, which the guard judges by the files it names (hooks/patch-files.ts). */
export const PATCH_TOOL = 'apply_patch'

/** The command line of a tool call as the hook is given it, or null when the call has none. */
export const commandOfCall = (input: Readonly<Record<string, unknown>>): string | null => (input.tool_name === PATCH_TOOL ? null : commandOf(input.tool_input))

/** Whether a tool that runs a command line is given a command that is no string, which no guard can judge. One with no command at all runs none (a Monitor that watches a WebSocket). */
export function hasUnreadCommand(input: Readonly<Record<string, unknown>>): boolean {
  const command = (input.tool_input as { command?: unknown } | null | undefined)?.command
  return isCommandTool(input.tool_name) && command !== undefined && typeof command !== 'string'
}
