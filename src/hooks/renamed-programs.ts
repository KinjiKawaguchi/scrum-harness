import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GUARDED_PROGRAMS, TEXT_TOOLS, effective } from './command-reach.ts'
import { isSubstituted, type SimpleCommand } from './shell-words.ts'

/**
 * What changes which program a name runs, so that a line the guard takes for text, or for a harmless program, is something else: a function or an alias with the name of a
 * tool the guard trusts, a link or a copy of a guarded program under another name, and a path that is a link to one.
 */

/** The names the guard trusts to do what they say: the tools that only show text, git (for the paths behind its `--`), and the commands that change the folder. */
const TRUSTED_NAMES: ReadonlySet<string> = new Set([...TEXT_TOOLS, 'git', 'cd', 'pushd', 'popd'])

/** The harness's own command file: the only `cli.ts` that is a guarded program, since any project may have a file of that name. */
const HARNESS_CLI = fileURLToPath(new URL('../cli.ts', import.meta.url))

const NAME_CHARACTERS = '[^\\s;&|(){}<>="\'`$\\]]'
/** `name ()` and `name()`, also behind other names (`a name()` in zsh) and with the name quoted or with a backslash in it. */
const FUNCTION_DEFINITION = new RegExp(`(?:^|[\\s;&|(){}\`])(["']?${NAME_CHARACTERS}+["']?)\\s*\\(\\s*\\)`, 'g')
/** `function name`, `function -T name`, and `function a name` (zsh gives one body to several names). */
const FUNCTION_KEYWORD = /(?:^|[\s;&|(){}`])function\s+([^{(;&|\n]*)/g
/**
 * The tables of zsh that hold functions, aliases and the paths of commands, named with the name they are given to: `functions[name]`, `aliases[name]`, `commands[name]`. It does
 * not matter how the entry is set (an assignment, `${...::=...}` in an expansion, `printf -v` into it), since each of those writes it.
 */
const ZSH_TABLE = /\b(?:functions|aliases|galiases|saliases|commands)\[\s*(["']?[^\]\s]+["']?)\s*\]/g

const plain = (name: string): string => name.replace(/["'\\]/g, '')

/** The programs a guard keeps an agent from, by the names they have. */
const KEPT_PROGRAMS = new Set([...GUARDED_PROGRAMS, 'cli.ts'])

const namesKeptProgram = (text: string): boolean => [...KEPT_PROGRAMS].some((name) => new RegExp(`(?<![\\w.-])${name.replace('.', '\\.')}(?![\\w-])`).test(text))

/** The names that a line gives to a function, an alias or a command path, in any of the forms the shells have. */
function givenNames(source: string, commands: readonly SimpleCommand[]): readonly string[] {
  const found: string[] = []
  for (const match of source.matchAll(FUNCTION_DEFINITION)) found.push(match[1] as string)
  for (const match of source.matchAll(FUNCTION_KEYWORD)) found.push(...(match[1] as string).split(/\s+/).filter((word) => word !== '' && !word.startsWith('-')))
  for (const match of source.matchAll(ZSH_TABLE)) found.push(match[1] as string)
  for (const command of commands) {
    const words = effective(command.words)
    const program = basename(words[0] ?? '')
    // `alias name=text`, `hash name=path`.
    if (program === 'alias' || program === 'hash') found.push(...words.slice(1).filter((word) => word.includes('=')).map((word) => word.split('=')[0] as string))
  }
  return found.map(plain)
}

/**
 * Whether the line gives the name of a tool the guard trusts to a function, an alias or a path (so that the trusted name runs something else), while the line also names a program
 * the guard keeps an agent from: without one there is nothing for the stand-in to reach.
 */
export function redefinesTrustedTool(source: string, commands: readonly SimpleCommand[]): boolean {
  if (!namesKeptProgram(source)) return false
  return givenNames(source, commands).some((name) => TRUSTED_NAMES.has(name))
}

const MAKES_ANOTHER_NAME = new Set(['ln', 'cp', 'mv', 'install', 'rsync'])

const expandedHome = (word: string): string => (word === '~' || word.startsWith('~/') ? `${homedir()}${word.slice(1)}` : word)

/** Whether a path is a folder that exists: a folder copied under another name is not the program, whatever it is called. */
function isFolder(word: string, cwd: string | null): boolean {
  const path = expandedHome(word)
  if (!path.startsWith('/') && cwd === null) return false
  try {
    return statSync(resolve(cwd ?? '/', path)).isDirectory()
  } catch {
    return false
  }
}

/** Whether a word names a program the guard keeps an agent from: by its file name, and for `cli.ts` only the harness's own file. */
function isKeptProgramFile(word: string, cwd: string | null): boolean {
  const name = basename(word)
  if (name === 'cli.ts') return (word.startsWith('/') || word.startsWith('~') || cwd !== null) && resolve(cwd ?? '/', expandedHome(word)) === HARNESS_CLI
  return GUARDED_PROGRAMS.has(name)
}

/**
 * Whether a command links, copies or moves a guarded program, which gives it a name the guard does not know it by. What it makes is a file, so the last operand (the place it
 * goes), a word that ends in `/`, and a folder are not the program. What an expansion makes of an operand is not in the words, so an operand that is one counts when the line
 * names a guarded program anywhere (`source`). A copy made another way (a redirection, `dd`, a different tool) is out of reach: a list of ways to copy a file has no end, and a
 * script file does the same.
 */
export function renamesGuardedProgram(words: readonly string[], source: string, cwd: string | null): boolean {
  if (!MAKES_ANOTHER_NAME.has(basename(words[0] ?? ''))) return false
  const operands = words.slice(1).filter((word) => !word.startsWith('-'))
  const sources = operands.length > 1 ? operands.slice(0, -1) : operands
  return sources.some((word) => !word.endsWith('/') && (isSubstituted(word) ? namesKeptProgram(source) : isKeptProgramFile(word, cwd) && !isFolder(word, cwd)))
}

/** The words of a command with its program named by what it really is when it is given as a path that is a link to a guarded program. */
export function linkedProgramNamed(words: readonly string[], cwd: string | null, canonical: (path: string) => string): readonly string[] {
  const program = words[0]
  if (program === undefined || !program.includes('/') || program.includes('$') || program.includes('`')) return words
  const spelled = expandedHome(program)
  const path = spelled.startsWith('/') ? spelled : cwd === null ? null : resolve(cwd, spelled)
  if (path === null) return words
  const real = canonical(path)
  return isKeptProgramFile(real, null) && !isKeptProgramFile(program, cwd) ? [basename(real), ...words.slice(1)] : words
}
