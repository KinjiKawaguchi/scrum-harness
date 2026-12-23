import { homedir } from 'node:os'
import { join } from 'node:path'

/** The fields of a file tool's input that name a file or a folder. */
const PATH_KEYS = ['file_path', 'notebook_path', 'path'] as const

const inputOf = (input: Record<string, unknown>): Record<string, unknown> => (typeof input.tool_input === 'object' && input.tool_input !== null ? (input.tool_input as Record<string, unknown>) : {})

/** A path as the file tools take it: `~` is the home folder, and a relative path starts in the folder the session is in. A `..` stays as it is written, since what it leaves depends on the links in front of it. */
function placed(path: string, cwd: string | null): string {
  if (path === '~' || path.startsWith('~/')) return join(homedir(), path.slice(1))
  return path.startsWith('/') || cwd === null ? path : `${cwd}/${path}`
}

/** The folder the session is in when it calls the tool, when the hook is told one. */
const cwdOf = (input: Record<string, unknown>): string | null => (typeof input.cwd === 'string' && input.cwd.startsWith('/') ? input.cwd : null)

/** The files and folders a file tool is given. */
export function filesOf(input: Record<string, unknown>): readonly string[] {
  const given = inputOf(input)
  return PATH_KEYS.flatMap((key) => (typeof given[key] === 'string' ? [placed(given[key] as string, cwdOf(input))] : []))
}

/** The folders whose files a tool prints from, with all that is below them: the folder `Grep` is given, or the one the session is in when it is given none. Other tools print no file of a folder. */
export function foldersPrintedFrom(input: Record<string, unknown>): readonly string[] {
  if (input.tool_name !== 'Grep') return []
  const files = filesOf(input)
  return files.length > 0 ? files : [cwdOf(input) ?? '.']
}
