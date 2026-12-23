import { lstatSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GUARDED_PROGRAMS, TEXT_TOOLS, effective, isInterpreter } from './command-reach.ts'
import { nameOf, onDisk } from './disk-names.ts'
import { ANY_IN_NAME, itself, MANY_IN_NAME, matchesWhole } from './glob-match.ts'
import { checkTime, OutOfTime } from './judging-time.ts'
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

/** Whether a text names a kept program as a word of its own: a folder of that name (`agency/`, `~/work/agency`) is not the program. */
const namesKeptProgram = (text: string): boolean => [...KEPT_PROGRAMS].some((name) => new RegExp(`(?<![\\w./-])${name.replace('.', '\\.')}(?![\\w/-])`).test(onDisk(text)))

/**
 * Whether a line names a kept program in its text or in the words the reader made of it (the shell joins `ag""ency` into one name; the text holds it in two pieces): as a word of
 * its own. A path that goes through a folder of that name is not the program.
 */
/** What a word of the form `NAME=value` or `NAME+=value` gives, or nothing for another word: a variable may hold the program wherever it is set. */
const valueOfAssignment = (word: string): string => /^[A-Za-z_]\w*\+?=(.*)$/s.exec(word)?.[1] ?? ''

export const namesKeptProgramIn = (source: string, commands: readonly SimpleCommand[]): boolean =>
  namesKeptProgram(source) || commands.some(({ words }) => words.some((word) => (!word.includes('/') && KEPT_PROGRAMS.has(nameOf(word))) || KEPT_PROGRAMS.has(nameOf(valueOfAssignment(word)))))

/** The names that a line gives to a function, an alias or a command path, in any of the forms the shells have. */
function givenNames(source: string, commands: readonly SimpleCommand[]): readonly string[] {
  const found: string[] = []
  for (const match of source.matchAll(FUNCTION_DEFINITION)) found.push(match[1] as string)
  for (const match of source.matchAll(FUNCTION_KEYWORD)) found.push(...(match[1] as string).split(/\s+/).filter((word) => word !== '' && !word.startsWith('-')))
  for (const match of source.matchAll(ZSH_TABLE)) found.push(match[1] as string)
  for (const command of commands) {
    const words = effective(command.words)
    const program = nameOf(words[0] ?? '')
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
  if (!namesKeptProgramIn(source, commands)) return false
  return givenNames(source, commands).some((name) => TRUSTED_NAMES.has(name))
}

const MAKES_ANOTHER_NAME = new Set(['ln', 'cp', 'mv', 'install', 'rsync'])

/** Whether a program makes another name for a file: a link, a copy or a move. */
export const isMakingAnotherName = (name: string): boolean => MAKES_ANOTHER_NAME.has(name)

const expandedHome = (word: string): string => (word === '~' || word.startsWith('~/') ? `${homedir()}${word.slice(1)}` : word)

/** Whether a path is a folder that exists: a folder copied under another name is not the program, whatever it is called. */
function isFolder(word: string, cwd: string | null): boolean {
  const path = expandedHome(word)
  if (!path.startsWith('/') && cwd === null) return false
  try {
    return statSync(fromFolder(cwd ?? '/', path)).isDirectory()
  } catch {
    return false
  }
}

/** Whether a word names a program the guard keeps an agent from: by its file name, and for `cli.ts` only the harness's own file. */
export function isKeptProgramFile(word: string, cwd: string | null): boolean {
  const name = nameOf(word)
  if (name === 'cli.ts') return (word.startsWith('/') || word.startsWith('~') || cwd !== null) && resolve(cwd ?? '/', expandedHome(word)) === HARNESS_CLI
  return GUARDED_PROGRAMS.has(name)
}

/** The variables the line sets to a text that has no expansion in it, as `NAME=value` in front of a command or after `export`. */
export function literalAssignments(commands: readonly SimpleCommand[]): ReadonlyMap<string, string> {
  const values = new Map<string, string>()
  const unknown = new Set<string>()
  for (const { words } of commands) {
    for (const word of words) {
      const match = /^([A-Za-z_]\w*)(\+?)=(.*)$/s.exec(word)
      if (match === null) continue
      const [, name, appends, value] = match as unknown as [string, string, string, string]
      if (appends === '+' || /[$`]/.test(value) || isSubstituted(value) || (values.has(name) && values.get(name) !== value)) unknown.add(name)
      else values.set(name, value)
    }
  }
  for (const name of unknown) values.delete(name)
  return values
}

/** An operand with the variables of the line put in, or `null` when one of them is not set to a known text in the line. */
export function withKnownVariables(word: string, known: ReadonlyMap<string, string>): string | null {
  let unknown = false
  const put = word.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (_, braced: string | undefined, bare: string | undefined) => {
    const value = known.get((braced ?? bare) as string)
    if (value === undefined) unknown = true
    return value ?? ''
  })
  return unknown || /[$`]/.test(put) ? null : put
}

/**
 * What is read from the whole line once, however many commands of it are judged: the variables it sets to a text, and whether it names a kept program. Reading them again for each
 * command would take the time of the line for each of them.
 */
const lineFacts = new WeakMap<readonly SimpleCommand[], { readonly known: ReadonlyMap<string, string>; readonly namesKept: () => boolean }>()
function factsOf(source: string, commands: readonly SimpleCommand[]): { readonly known: ReadonlyMap<string, string>; readonly namesKept: () => boolean } {
  const seen = lineFacts.get(commands)
  if (seen !== undefined) return seen
  let names: boolean | null = null
  const facts = { known: literalAssignments(commands), namesKept: (): boolean => (names ??= namesKeptProgramIn(source, commands)) }
  lineFacts.set(commands, facts)
  return facts
}

/**
 * Whether a command links, copies or moves a guarded program, which gives it a name the guard does not know it by. What it makes is a file, so the last operand (the place it
 * goes), a word that ends in `/`, and a folder are not the program. An operand with an expansion is read with the variables the line itself sets to a text; when what it holds
 * is not known, it counts when the line names a guarded program as a word of its own, or sets a variable to one (`source`, and the words the reader made). A copy made another way (a redirection, `dd`, a different
 * tool) is out of reach: a list of ways to copy a file has no end, and a script file does the same.
 */
export function renamesGuardedProgram(words: readonly string[], source: string, cwd: string | null, commands: readonly SimpleCommand[]): boolean {
  if (!MAKES_ANOTHER_NAME.has(nameOf(words[0] ?? ''))) return false
  const operands = words.slice(1).filter((word) => !word.startsWith('-'))
  const sources = operands.length > 1 ? operands.slice(0, -1) : operands
  const { known, namesKept } = factsOf(source, commands)
  const isProgram = (word: string): boolean => {
    if (word.endsWith('/')) return false
    if (!isSubstituted(word) && !/[$`]/.test(word)) return isKeptProgramFile(word, cwd) && !isFolder(word, cwd)
    const put = withKnownVariables(word, known)
    return put === null ? KEPT_PROGRAMS.has(nameOf(word)) || namesKept() : !put.endsWith('/') && isKeptProgramFile(put, cwd) && !isFolder(put, cwd)
  }
  return sources.some(isProgram)
}

/**
 * A path from a folder, with the `..` in it left as it is: the disk takes `..` after a link to a folder to be the folder that the link leads to, and a path that `resolve` has taken
 * `..` out of as text names another file than the one the shell runs.
 */
export const fromFolder = (folder: string, path: string): string => (path.startsWith('/') ? path : `${folder.replace(/\/+$/, '')}/${path}`)

/** The most words of a command that are looked up on the disk, and the most links of a folder that a pattern is matched against. */
const MOST_WORDS_LOOKED_UP = 64
const MOST_NAMES_IN_A_FOLDER = 4096

/** The characters of a pattern. A class in brackets is taken for any one character. */
export const PATTERN_CHARACTERS = /[*?[]/
const CLASS = /\[[!^]?\]?[^\]]*\]/g

/** The links in a folder that a word with a pattern in its last part stands for, as paths, or none when it cannot be told. */
export function matchedBy(word: string, cwd: string | null): readonly string[] {
  const spelled = expandedHome(word)
  const at = spelled.lastIndexOf('/')
  const folder = at === -1 ? '.' : spelled.slice(0, at + 1)
  const last = spelled.slice(at + 1)
  if (PATTERN_CHARACTERS.test(folder) || !PATTERN_CHARACTERS.test(last)) return []
  const where = folder.startsWith('/') ? folder : cwd === null ? null : fromFolder(cwd, folder)
  if (where === null) return []
  const wanted = last.replace(CLASS, '?').replace(/\*+/g, '*').split('').flatMap((one) => (one === '*' ? [MANY_IN_NAME] : one === '?' ? [ANY_IN_NAME] : itself(one)))
  checkTime()
  try {
    // Only a link can be a guarded program under another name, and a folder has few of them: the pattern is matched against those alone.
    return readdirSync(where, { withFileTypes: true }).filter((entry) => entry.isSymbolicLink()).slice(0, MOST_NAMES_IN_A_FOLDER).filter(({ name }) => (checkTime(), matchesWhole(wanted, name))).map(({ name }) => fromFolder(where, name))
  } catch (error) {
    if (error instanceof OutOfTime) throw error
    return []
  }
}

/** The file a word names on the disk, or the files a pattern in it stands for: found by the folder the command runs in. */
function filesOf(word: string, cwd: string | null): readonly string[] {
  if (word.startsWith('-') || word.includes('$') || word.includes('`') || word.length > 4096) return []
  const spelled = expandedHome(word)
  const itself = spelled.startsWith('/') ? [spelled] : cwd === null ? [] : [fromFolder(cwd, spelled)]
  // In quotes a `*` is a character of a name, so the word may be the file it spells, too.
  return PATTERN_CHARACTERS.test(word) ? [...itself, ...matchedBy(word, cwd)] : itself
}

const isLink = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

/**
 * The words of a command with each word that is a link to a guarded program named by what it really is: the program of the command, and the operands too, since a wrapper runs
 * what it is given (`xargs`, a shell) and a copy of a link is a copy of the program. A word that is a pattern is taken for any file it matches.
 */
export function linkedProgramNamed(words: readonly string[], cwd: string | null, canonical: (path: string) => string, most: number = MOST_WORDS_LOOKED_UP): readonly string[] {
  const named = words.map((word, index) => {
    // The program of a command is looked for by the search path unless it has a folder in it.
    if (index >= most || (index === 0 && !word.includes('/')) || isKeptProgramFile(word, cwd)) return word
    const real = filesOf(word, cwd).filter((path) => (checkTime(), isLink(path))).map((path) => (checkTime(), canonical(path))).find((path) => isKeptProgramFile(path, null) && !isFolder(path, null))
    return real === undefined ? word : basename(real)
  })
  return named.every((word, index) => word === words[index]) ? words : named
}

/**
 * What can give a name another meaning, whatever the name is and however it is spelled: a definition (`()`, `function`), a table of zsh or bash, the search path, and the commands
 * that define, load or read definitions.
 */
const GIVES_A_NAME = /\(\s*\)|(?<![\w./-])(?:functions?|(?:dis_)?(?:functions|[gs]?aliases|commands)|BASH_(?:CMDS|ALIASES)|PATH|path|FPATH|fpath)(?![\w./-])/
const NAMING_COMMANDS = new Set(['alias', 'hash', 'autoload', 'source', '.', 'functions'])

/**
 * Whether the line has anything that can give a name another meaning. The tools that only show text are then not trusted to do so: what stands behind them is read as what stands
 * behind any program. That does not depend on reading which name is given, which has more spellings than a pattern can hold.
 */
export function canRenameTools(source: string, commands: readonly SimpleCommand[]): boolean {
  if (GIVES_A_NAME.test(source.replace(/\\\n/g, ''))) return true
  return commands.some((command) => NAMING_COMMANDS.has(nameOf(effective(command.words)[0] ?? '')) || command.words.some((word) => GIVES_A_NAME.test(word)))
}

/** The words of a text tool whose name may stand for another program, as those of a program nobody knows; other words as they are. */
export const asUnknownProgram = (words: readonly string[]): readonly string[] => (TEXT_TOOLS.has(basename(words[0] ?? '')) ? ['unknown-program', ...words.slice(1)] : words)

/** A word that is a kept program by itself, not a folder of that name (`agency-core/`) or a part of a file's name. */
const KEPT_PROGRAM_WORD = /(?<![\w-])(?:agency|scrum(?:\.sh)?|cli\.ts)(?![\w/-])/

/** Whether the words are those of a program that runs what it is given (an interpreter, `eval`, `source`) and name a kept program. */
export const mayRunAKeptProgram = (words: readonly string[]): boolean =>
  words.some((word) => isInterpreter(nameOf(word)) || ['eval', 'source', '.'].includes(word)) && words.some((word) => KEPT_PROGRAM_WORD.test(onDisk(word)))
