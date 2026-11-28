import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { configPath } from '../config.ts'
import type { Paths } from '../store.ts'

/**
 * What the `PreToolUse` guard refuses an agent of the team while the owner's messages are on: the commands and file writes that would make the owner's
 * words appear in another session. An agent that can call the runtime command (or its socket), sign with a key kept in a file, or write the harness's
 * configuration or its message store, can put text in front of another agent as the owner's. The guard is a deterrent and not a boundary: it reads a command's
 * text, and a session that is set on it can reach the same files another way. The boundary is that the harness checks the owner's device signature itself
 * (src/talk/verify.ts) against a root key pinned in the configuration, and, last, that agents run under another OS user than the node.
 */

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const PATH_KEYS = ['file_path', 'notebook_path', 'path'] as const

/** The harness's runtime command, its server and its socket. */
const RUNTIME = /(?:^|[\s;&|(`"'/])(?:scrum|cli\.ts)\s+(?:--\S+\s+)*runtime(?:-serve|-stop)?(?=$|[\s;&|)`"'])|\.runtime\.sock/
/** Commands of the `agency` CLI that sign with a key kept in a file. */
const SIGNING = /(?:^|[\s;&|(`"'/])agency\s+(?:\S+\s+){0,3}?(?:decide|device-add|device-remove|root-rotate|root-recover|root-recovery|message)(?=$|[\s;&|)`"'])/
/** What changes a file, in a command: a redirect, a copy, a move, a remove, an in-place edit, or a language that can write. */
const WRITES = /(?:>|\btee\b|\bsed\b[^|;&]*\s-[a-z]*i|\bperl\b[^|;&]*\s-[a-z]*i|\bmv\b|\bcp\b|\brm\b|\btruncate\b|\bdd\b|\binstall\b|\bpython3?\b|\bnode\b|\bruby\b|\bed\b|\bcurl\b[^|;&]*\s-o\b)/

/** What a path may be written as: the full path, and with the home directory spelled `~` or `$HOME`. */
function spellings(path: string): readonly string[] {
  const home = homedir()
  const underHome = path.startsWith(`${home}${sep}`) ? path.slice(home.length + 1) : null
  return underHome === null ? [path] : [path, `~/${underHome}`, `$HOME/${underHome}`, `\${HOME}/${underHome}`]
}

/** Whether a path is the configuration file or inside the message store. */
function isProtected(path: string, p: Paths): boolean {
  const target = resolve(path)
  const talk = join(p.dir, 'talk')
  return target === resolve(configPath(p.dir)) || target === talk || target.startsWith(`${talk}${sep}`)
}

function filesOf(input: Record<string, unknown>): readonly string[] {
  const toolInput = typeof input.tool_input === 'object' && input.tool_input !== null ? (input.tool_input as Record<string, unknown>) : {}
  return PATH_KEYS.flatMap((key) => (typeof toolInput[key] === 'string' ? [toolInput[key] as string] : []))
}

/** The reason a tool call is refused, or null when it is not. */
export function selfGuardReason(input: Record<string, unknown>, p: Paths): string | null {
  const tool = typeof input.tool_name === 'string' ? input.tool_name : ''
  if (FILE_TOOLS.has(tool)) {
    return filesOf(input).some((path) => isProtected(path, p)) ? "it writes the harness's configuration or its message store" : null
  }
  if (tool !== 'Bash') return null
  const command = typeof (input.tool_input as { command?: unknown } | undefined)?.command === 'string' ? ((input.tool_input as { command: string }).command) : ''
  if (RUNTIME.test(command)) return "it calls the harness's runtime command or its socket, which the node alone uses"
  if (SIGNING.test(command)) return 'it signs with a key kept in a file, which would make the words of the owner appear'
  const protectedPaths = [configPath(p.dir), join(p.dir, 'talk')].flatMap(spellings)
  return protectedPaths.some((path) => command.includes(path)) && WRITES.test(command) ? "it writes the harness's configuration or its message store" : null
}
