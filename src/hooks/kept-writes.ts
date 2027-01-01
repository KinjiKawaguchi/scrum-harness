import { resolve, sep } from 'node:path'
import { AWK_MAY_OPEN_A_FILE, AWK_OPENS_A_FILE } from './awk-targets.ts'
import { writesInCode } from './code-paths.ts'
import type { Paths } from '../store.ts'
import { foldersWritten } from './written-part.ts'
import { executedByFind, isInterpreter, nonOptions, WRITES_ANY, WRITES_LAST } from './command-reach.ts'
import { includesOnDisk, isInsideOnDisk, nameOf, onDisk } from './disk-names.ts'
import { gitSubcommand } from './git-commands.ts'
import { canonical, targetsOf } from './real-paths.ts'
import { readingsOf } from './folder-paths.ts'
import { type SimpleCommand } from './shell-words.ts'
import { withoutOwnSigns } from './own-signs.ts'
import { isMerelyRead } from './code-reads.ts'
import { isCodeWord, MOST_INTERPRETER_CODE } from './interpreter-code.ts'
import { writesByItsArguments } from './opens-otherwise.ts'
import { namedByOption } from './option-targets.ts'
import { namedForOutput } from './output-options.ts'
import { EDITORS, toolOf } from './tool-names.ts'
import { writtenInFront } from './front-files.ts'
import { scriptWords } from './script-words.ts'
import { type Unpacked } from './unpacks.ts'
import { changesByFind, partsOfFind, type Writes } from './found-changes.ts'
import { guardedTargets, CONFIGURATION_FILES, expanded, NONE, UNTRACED, isAwayFromGuarded, isProtectedWord, PROTECTED_NAMES, storeSpellings } from './kept-paths.ts'

/** Whether a command writes to a kept place: the store, or the files of a worktree that run code at its next start. */

/** Tools whose output flag names the file they write, with the flags: `sort -o f`, `--output=f`, `-of`. */
const OUTPUT_FLAGS: ReadonlyMap<string, readonly string[]> = new Map([
  ['sort', ['-o', '--output']],
  ['git', ['-o', '--output']],
  ['git config', ['-f', '--file']],
  ['gpg', ['-o', '--output']],
  ['openssl', ['-out']],
  ['zip', []],
])
/** What an interpreter's code does to a file it writes. */
const WRITE_CALLS = /(?:writeFile|writeSync|appendFile|copyFile|rename|symlink|unlink|rmSync|\.write\(|write_text|write_bytes|shutil|\bopen\([\s\S]*?['"](?:[bt+]*[wax][bt+]*|[bt]*r[bt]*\+[bt]*|[bt]*\+[bt]*r[bt]*|>>?)(?::[^'"]*)?['"]|(?<![=\-])>>?\s*['"]?\$?[~/\w]|>>?\s*['"]?[~/])/

/** What a write is judged against: whether a word of a command names it, and the spellings by which an interpreter's code would. */
type Target = { readonly isWord: (word: string) => boolean; /** A word that is judged by a reading of its own */ readonly expression?: { readonly at: number; readonly isWord: (word: string) => boolean }; readonly isRedirect?: (word: string) => boolean; readonly spellings: readonly string[]; readonly codePatterns?: readonly RegExp[]; readonly refusesUnlessRead?: boolean; readonly isOfUnknownFiles?: boolean; readonly isOfReadingLine?: boolean }

export const CODE_PATTERNS: readonly RegExp[] = [PROTECTED_NAMES]


/** Whether any of the code in an interpreter's words does more than read, or is too long to judge. */
export const hasCodeBeyondReading = (words: readonly string[]): boolean => words.slice(1).filter(isCodeWord).some((word) => word.length > MOST_INTERPRETER_CODE || !isMerelyRead(word, words.slice(0, 1)))

/** Whether a command writes the configuration or the message store. `expression` is the place in `words` of a word that is read as no pattern (sed-expression.ts). */
export const writesStore = (command: SimpleCommand, words: readonly string[], p: Paths, cwd: string | null, refusesUnknownTargets: boolean, reassigned: ReadonlySet<string>, filled: ReadonlySet<string> = NONE, expression: number | null = null, isOfReadingLine = false): boolean => {
  const isStoreWord = (word: string, isNoPattern: boolean): boolean => isProtectedWord(refusesUnknownTargets ? withoutOwnSigns(word, words[0] ?? '', filled) : word, p, cwd, refusesUnknownTargets, reassigned, isNoPattern)
  return writesTo(command, words, { isWord: (word) => isStoreWord(word, false), ...(expression === null ? {} : { expression: { at: expression, isWord: (word: string) => isStoreWord(word, isAwayFromGuarded(cwd, p)) } }), ...(nameOf(words[0] ?? '') === 'sed' ? {} : { isRedirect: (word: string) => isProtectedWord(refusesUnknownTargets && toolOf(words[0] ?? '') !== 'sed' ? withoutOwnSigns(word, words[0] ?? '', filled) : word, p, cwd, refusesUnknownTargets, reassigned) }), spellings: storeSpellings(p), codePatterns: CODE_PATTERNS, refusesUnlessRead: true, isOfUnknownFiles: refusesUnknownTargets, isOfReadingLine })
}

/** Whether a tool that takes the names of its files from an archive or a patch writes in a guarded folder: in the folder itself, or in one above it where the tool makes the folders below. */
export function unpacksIntoStore(unpacked: readonly Unpacked[], p: Paths, cwd: string | null, reassigned: ReadonlySet<string>): boolean {
  if (unpacked.length === 0) return false
  if (reassigned.size > 0 && unpacksIntoStore(unpacked, p, cwd, NONE)) return true
  const guarded = guardedTargets(p)
  return unpacked.some(({ place, isBelowToo }) => {
    if (isProtectedWord(place, p, cwd, false, reassigned)) return true
    const path = expanded(place, p, cwd, reassigned)
    if (isBelowToo && foldersWritten(path, cwd, guarded).some((folder) => guarded.some((one) => isInsideOnDisk(one, folder)))) return true
    if (!isBelowToo || (!path.startsWith('/') && (cwd === null || cwd === UNTRACED))) return false
    return readingsOf(cwd === null || cwd === UNTRACED ? '/' : cwd, path).flatMap(targetsOf).some((folder) => guarded.some((one) => folder === sep || isInsideOnDisk(one, folder)))
  })
}

/** What a ticket session's worktree has that runs code at its next start (`projectHookFilesOf`), and the worktree: a relative word is the worktree's until a `cd`. */
export type ProjectFiles = { readonly root: string; readonly files: readonly string[] }

export function projectTarget(project: ProjectFiles, p: Paths, cwd: string | null): Target {
  const isInside = (target: string): boolean => project.files.some((file) => [file, canonical(file)].some((one) => isInsideOnDisk(target, one)))
  const isWord = (word: string): boolean => {
    const path = expanded(word.replace(/^of=/, ''), p)
    if (path.includes('$') || path.startsWith('-')) return false
    return readingsOf(cwd ?? project.root, path).some((reading) => isInside(reading) || isInside(canonical(reading)))
  }
  return { isWord, spellings: project.files }
}

/** Whether a word is the option of `tar` that extracts: `-x…`, `--extract`, or the old form `xzf` with no dash. */
const extracts = (rest: readonly string[]): boolean => rest.some((word, index) => word === '--extract' || /^-[a-zA-Z]*x/.test(word) || (index === 0 && /^[a-zA-Z]*x[a-zA-Z]*$/.test(word)))

/** Where `tar -x` or `unzip` may put what it unpacks: the folder its `-C`, `--directory` or `-d` names, else where it runs. */
function unpackedInto(rest: readonly string[], cwd: string | null, root: string): readonly string[] {
  const at = rest.findIndex((word) => word === '-C' || word === '-d' || word.startsWith('--directory='))
  const word = at === -1 ? undefined : rest[at]?.startsWith('--directory=') ? rest[at]?.slice('--directory='.length) : rest[at + 1]
  return readingsOf(cwd ?? root, word ?? '.')
}

/**
 * Commands that put files in the worktree without naming where: `git checkout` and `git restore` of a protected path (a word names it), `git apply`, `git am`
 * and `git stash pop` or `apply` (what they write is in a patch or a stash that the line does not show), and `tar -x` or `unzip` into the worktree.
 */
function writesProjectByTool(words: readonly string[], project: ProjectFiles, target: Target, cwd: string | null): boolean {
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  if (name === 'git') {
    const sub = gitSubcommand(rest)
    if (sub === null) return false
    if (['checkout', 'restore', 'switch'].includes(sub.name)) return sub.after.some(target.isWord)
    return sub.name === 'apply' || sub.name === 'am' || (sub.name === 'stash' && ['pop', 'apply'].includes(sub.after[0] ?? ''))
  }
  if (name !== 'unzip' && !(name === 'tar' && extracts(rest))) return false
  return unpackedInto(rest, cwd, project.root).some((into) => isInsideOnDisk(into, resolve(project.root)))
}

/** Whether a command writes the worktree's project files, directly or by a tool that unpacks or restores files. */
export const writesProject = (command: SimpleCommand, words: readonly string[], project: ProjectFiles, p: Paths, cwd: string | null): boolean => {
  const target = projectTarget(project, p, cwd)
  return writesTo(command, words, target) || writesProjectByTool(words, project, target, cwd)
}

/** Whether a command writes what a command or file tool would: a redirect whose target is one, a command that changes a file it is given, an interpreter with a write call. */
function writesTo(command: SimpleCommand, words: readonly string[], target: Target): boolean {
  const protectedWord = target.isWord
  if (command.redirects.some(target.isRedirect ?? protectedWord)) return true
  // Where a variable can be any file, only an option that says that it writes is judged.
  if ([...namedForOutput(words, command.words), ...namedByOption(words, target.isOfReadingLine)].some(({ place, isPlain }) => (isPlain || target.isOfUnknownFiles !== true) && protectedWord(place))) return true
  // A file that the code of an editor or another program names is one that it may write, as one among its words is. Where a variable can be any file, code is left to the paths that it writes out.
  if (target.isOfUnknownFiles !== true && writesInCode(words, command.heredocs ?? [], protectedWord, target.spellings, target.expression?.at)) return true
  // What a program in front writes by an option of its own (`time -o file`) is written as by a redirection.
  if (writtenInFront(command.words).some(protectedWord)) return true
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  if (name === 'script') return scriptWords(rest).written.some(protectedWord)
  const files = nonOptions(rest)
  if (WRITES_ANY.has(name) || EDITORS.has(name)) return rest.some((word) => protectedWord(word))
  if (WRITES_LAST.has(name)) return protectedWord(files.at(-1) ?? '')
  if (name === 'find') {
    // `find <store> -delete`, and `find <store> -exec rm {} \\;`: what it is run on is the store, and `{}` is each file it finds.
    const { roots, tests } = partsOfFind(rest)
    if (!roots.some(protectedWord)) return false
    const run = executedByFind(words).map((one) => toolOf(one.words[0] ?? ''))
    if (rest.includes('-delete') || run.some((one) => WRITES_ANY.has(one) || WRITES_LAST.has(one) || EDITORS.has(one))) return true
    return changesByFind(tests, [...target.spellings, ...CONFIGURATION_FILES], writesFound)
  }
  if (name === 'dd') return rest.some((word) => word.startsWith('of=') && protectedWord(word))
  if (OUTPUT_FLAGS.has(name)) return writesByOutputFlag(name, rest, protectedWord)
  const isInPlace = rest.some((word) => /^-[a-zA-Z]*i/.test(word) || word === '--in-place') && rest.some((word, index) => (index + 1 === target.expression?.at ? target.expression.isWord(word) : protectedWord(word)))
  if (name === 'sed') return isInPlace
  if (name === 'perl' && isInPlace) return true
  if (name === 'curl' || name === 'wget') return rest.some((word) => protectedWord(word)) && rest.some((word) => /^(-[a-zA-Z]*[oO]|--output)/.test(word))
  const isNamed = (word: string): boolean => protectedWord(word) || target.spellings.some((spelling) => word.includes(spelling)) || (target.codePatterns ?? []).some((pattern) => pattern.test(word))
  // The code of awk opens files by its own redirections and pipes, and gawk can change a file in place.
  // A word of its code is looked at for the names a file has, not for a variable of its own (`$1`), which is a field.
  // A file can also be handed to its code as a variable (`-v name=file`, `name=file` among the operands, or in front of the command).
  const isNamedByAwk = (word: string): boolean => (isCodeWord(word) ? target.spellings.some((spelling) => includesOnDisk(word, spelling)) || (target.codePatterns ?? []).some((pattern) => pattern.test(onDisk(word))) : protectedWord(word) || protectedWord(word.replace(/^(?:-v)?[A-Za-z_]\w*=/, '')))
  if (name === 'awk') return command.words.some(isNamedByAwk) && (rest.includes('inplace') || rest.filter(isCodeWord).some((word) => (target.isOfUnknownFiles === true ? AWK_OPENS_A_FILE : AWK_MAY_OPEN_A_FILE).test(word)))
  if (isInterpreter(name)) {
    const code = rest.filter(isCodeWord)
    if (code.some((word) => word.length > MOST_INTERPRETER_CODE)) return true
    const isNamed = (word: string): boolean => protectedWord(word) || target.spellings.some((spelling) => includesOnDisk(word, spelling)) || (target.codePatterns ?? []).some((pattern) => pattern.test(onDisk(word)))
    if (writesByItsArguments(words, isNamed)) return true
    // A guarded file may be named by a word of the command (an argument, a variable set in front of it) and not by the code: the code is then judged as well.
    if (target.refusesUnlessRead === true) return command.words.some(isNamed) && hasCodeBeyondReading(words)
    return code.some((word) => isNamed(word) && WRITE_CALLS.test(word))
  }
  return false
}

/** Whether a command writes to a file that a search hands it. */
export const writesFound: Writes = (command, words, isFile) => writesTo(command, words, { isWord: isFile, spellings: ['{}'], refusesUnlessRead: true })

/** Whether a tool is given a protected file as what it writes: by its output flag (the next word, `--output=f`, or `-of`), or, for `zip`, as the archive. */
function writesByOutputFlag(name: string, rest: readonly string[], isProtectedWord: (word: string) => boolean): boolean {
  if (name === 'zip') return isProtectedWord(nonOptions(rest)[0] ?? '')
  const flags = [...(OUTPUT_FLAGS.get(name) ?? []), ...(name === 'git' && gitSubcommand(rest)?.name === 'config' ? (OUTPUT_FLAGS.get('git config') ?? []) : [])]
  return rest.some((word, index) =>
    flags.some((flag) => (word === flag && isProtectedWord(rest[index + 1] ?? '')) || (flag.startsWith('--') && word.startsWith(`${flag}=`) && isProtectedWord(word.slice(flag.length + 1))) || (!flag.startsWith('--') && flag.length === 2 && word.startsWith(flag) && word.length > 2 && isProtectedWord(word.slice(2)))),
  )
}
