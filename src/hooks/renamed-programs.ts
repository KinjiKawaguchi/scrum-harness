import { basename, resolve } from 'node:path'
import { GUARDED_PROGRAMS, TEXT_TOOLS, effective } from './command-reach.ts'
import { isSubstituted, type SimpleCommand } from './shell-words.ts'

/**
 * What changes which program a name runs, so that a line the guard takes for text, or for a harmless program, is something else: a function or an alias with the name of a
 * tool that only shows text, a link or a copy of a guarded program under another name, and a path that is a link to one.
 */

const FUNCTION_DEFINITION = /(?:^|[\s;&|(){}`])(?:function\s+)?(["']?[^\s;&|(){}<>="'`$]+["']?)\s*\(\s*\)/g
const FUNCTION_KEYWORD = /(?:^|[\s;&|(){}`])function\s+(["']?[^\s;&|(){}<>="'`$]+["']?)/g

const plain = (name: string): string => name.replace(/["'\\]/g, '')

/** Whether the line defines a function, or an alias, that has the name of a tool that only shows text: what such a name runs is then not what the guard takes it for. */
export function redefinesTextTool(source: string, commands: readonly SimpleCommand[]): boolean {
  const isTextName = (name: string): boolean => TEXT_TOOLS.has(plain(name))
  for (const pattern of [FUNCTION_DEFINITION, FUNCTION_KEYWORD]) {
    for (const match of source.matchAll(pattern)) if (isTextName(match[1] as string)) return true
  }
  return commands.some((command) => {
    const words = effective(command.words)
    return basename(words[0] ?? '') === 'alias' && words.slice(1).some((word) => isTextName(word.split('=')[0] as string))
  })
}

/** The programs a guard keeps an agent from, by the names they have. */
const KEPT_PROGRAMS = new Set([...GUARDED_PROGRAMS, 'cli.ts'])

const MAKES_ANOTHER_NAME = new Set(['ln', 'cp', 'mv', 'install', 'rsync'])

const namesKeptProgram = (text: string): boolean => [...KEPT_PROGRAMS].some((name) => new RegExp(`(?<![\\w.-])${name.replace('.', '\\.')}(?![\\w-])`).test(text))

/**
 * Whether a command links, copies or moves a guarded program, which gives it a name the guard does not know it by. What an expansion makes of an operand is not in the words,
 * so an operand that is one counts when the line names a guarded program anywhere (`source`).
 */
export function renamesGuardedProgram(words: readonly string[], source: string): boolean {
  if (!MAKES_ANOTHER_NAME.has(basename(words[0] ?? ''))) return false
  return words.slice(1).filter((word) => !word.startsWith('-')).some((word) => KEPT_PROGRAMS.has(basename(word)) || (isSubstituted(word) && namesKeptProgram(source)))
}

/** The words of a command with its program named by what it really is when it is given as a path that is a link to a guarded program. */
export function linkedProgramNamed(words: readonly string[], cwd: string | null, canonical: (path: string) => string): readonly string[] {
  const program = words[0]
  if (program === undefined || !program.includes('/') || program.includes('$') || program.includes('`')) return words
  const path = program.startsWith('/') ? program : cwd === null ? null : resolve(cwd, program)
  if (path === null) return words
  const real = basename(canonical(path))
  return KEPT_PROGRAMS.has(real) && !KEPT_PROGRAMS.has(basename(program)) ? [real, ...words.slice(1)] : words
}
