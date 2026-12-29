import { homedir } from 'node:os'
import { join } from 'node:path'
import { commandOf, PATCH_TOOL } from '../command-tools.ts'
import { readingsOf } from './folder-paths.ts'
import { filesOfPatch } from './patch-files.ts'

/** The tools that write files: judged for the harness's own files and for a key folder. */
export const FILE_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', PATCH_TOOL])
/** The tools that only read: judged for a key folder, not for the harness's own store (which the team may read). */
export const READ_TOOLS: ReadonlySet<string> = new Set(['Read', 'Grep', 'Glob'])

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

/** The files a patch names, each from the folder the session is in. A patch has no `~` for the home folder: Codex takes it for a name like any other, and takes `..` out as text. */
function patchedFiles(input: Record<string, unknown>): readonly string[] {
  const cwd = cwdOf(input)
  return filesOfPatch(commandOf(input.tool_input) ?? '').flatMap((path) => (cwd === null ? [path] : readingsOf(cwd, path)))
}

/** Whether a call that should change files names none that can be read: a patch without a line for a file, or a call that does not carry its patch where it is looked for. */
export const isUnreadPatch = (input: Record<string, unknown>): boolean => input.tool_name === PATCH_TOOL && patchedFiles(input).length === 0

/** The files and folders a file tool is given. */
export function filesOf(input: Record<string, unknown>): readonly string[] {
  if (input.tool_name === PATCH_TOOL) return patchedFiles(input)
  const given = inputOf(input)
  return PATH_KEYS.flatMap((key) => (typeof given[key] === 'string' ? [placed(given[key] as string, cwdOf(input))] : []))
}

/** The folders whose files a tool prints from, with all that is below them: the folder `Grep` is given, or the one the session is in when it is given none. Other tools print no file of a folder. */
export function foldersPrintedFrom(input: Record<string, unknown>): readonly string[] {
  if (input.tool_name !== 'Grep') return []
  const files = filesOf(input)
  return files.length > 0 ? files : [cwdOf(input) ?? '.']
}
