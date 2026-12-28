import { basename } from 'node:path'
import { nameOf } from './disk-names.ts'
import { editorLinesOnInput, linesOfEditor } from './editor-lines.ts'
import { asNamedProgram, SPLITS_LONG, takesNextByForm } from './front-forms.ts'
import { TEXT_TOOLS } from './program-kinds.ts'
import { foldersItStartsIn } from './folder-paths.ts'
import { gitCommandLines } from './git-commands.ts'
import { transferLines, transferTexts } from './transfer-lines.ts'
import { handedPathLines } from './handed-paths.ts'
import { handsOverItsWords, optionCommandLines } from './option-programs.ts'
import { toolRunLines, usesTheShell } from './tool-runs.ts'
import { writingShown } from './tool-values.ts'
import { opensPackageShell, packageLines } from './package-runners.ts'
import { fedAt, setsInput } from './fed-input.ts'
import { isOver, OutOfTime } from './judging-time.ts'
import { hasNumbers, inNumberPlaces, worksOutNumbers } from './number-places.ts'
import { type Aliases, aliasesOf, behindAlias, NO_ALIASES } from './line-aliases.ts'
import { linesOfParallel, PARALLELS, readBy, templateOf, UNTOLD } from './parallel-lines.ts'
import { isPipedTo } from './pipes.ts'
import { commandStrings, scriptWords } from './script-words.ts'
import { inEitherReading } from './shell-escapes.ts'
import { startsShellOnFedInput } from './shell-starters.ts'
import { simpleCommands, TOO_DEEP, type SimpleCommand } from './shell-words.ts'
import { isUnclearName, otherSpellings } from './spelled-names.ts'
import { ORDINARY_WORDS, toolAmongArguments, toolOf, usualName } from './tool-names.ts'
import { expectLinesOnInput, linesTypedBy, typedInTurn, typesInto } from './typed-lines.ts'
import { commandOpened, linesOfTerminal } from './window-lines.ts'
import { WRAPPERS } from './wrapper-table.ts'

export { TEXT_TOOLS }

/**
 * The commands a line of shell runs, as far as they can be told from the text: the ones it names, and the ones it hands on to (a shell's string, `eval`, `find -exec`,
 * `env -S`, `su -c`, `script -c`, `watch`, `parallel`, a text typed into a shell that runs). What is handed on in a way the text does not show (a shell that reads its commands from its input, a program that
 * takes its arguments from its input) is said so, as a command whose word is `TOO_DEEP`, so that what decides on the commands can refuse the line instead of clearing the part it saw.
 */

/** The programs that may stand in front of a command and run it, and the options of each that take a value. */
export { WRAPPERS }
/** The options of a program put in front of a command that take two values (`bwrap --bind from to`), which are not the command either. */
const PAIR_OPTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['bwrap', new Set(['--bind', '--bind-try', '--dev-bind', '--dev-bind-try', '--ro-bind', '--ro-bind-try', '--symlink', '--setenv', '--file', '--bind-data', '--ro-bind-data', '--chmod'])],
])
/** The words that come right after the options of a program that is put in front of a command and are its own: the lock file, the priority, the mask of processors. */
const OWN_WORDS: ReadonlyMap<string, number> = new Map([['flock', 1], ['chrt', 1], ['taskset', 1], ['chroot', 1], ['runcon', 1], ['setuidgid', 1], ['envuidgid', 1], ['envdir', 1], ['setlock', 1], ['cmake', 2]])
/** Options that stand where the own word would (`taskset -c list command`, `runcon -t type command`): with one of them the program has no such word. */
const OWN_WORD_REPLACED_BY: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['taskset', new Set(['-c', '--cpu-list'])],
  ['runcon', new Set(['-t', '--type', '-u', '--user', '-r', '--role', '-l', '--range', '-c', '--compute'])],
])
export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'rbash', 'ash', 'mksh', 'fish', 'bash-5.3', 'zsh-5.9', 'bash5', 'zsh5', 'rzsh', 'static-sh'])
/** The names of shells that are known since another name is judged as the tool. */
const ADDED_SHELLS = new Set(['bash5', 'zsh5', 'rzsh', 'static-sh'])
/** Commands that change every file they are given. */
export const WRITES_ANY = new Set(['mv', 'ln', 'tar', 'touch', 'chmod', 'chown', 'truncate', 'tee', 'rm', 'rmdir', 'unlink', 'shred', 'patch', 'gzip', 'gunzip', 'bzip2', 'bunzip2', 'xz', 'unxz', 'zstd', 'mkfifo'])
/** Commands that write their last argument (the destination); their sources are only read. */
export const WRITES_LAST = new Set(['cp', 'install', 'rsync', 'ditto', 'scp', 'sftp', 'split', 'csplit'])
/** Commands that run none of the words they are given and have no option that names a program to run: a word of theirs that is spelled like a shell is a file, a folder or a name. */
export const RUNS_NO_WORD = new Set(['mkdir', 'du', 'df', 'stat', 'file', 'basename', 'dirname', 'realpath', 'readlink', 'test', 'type', 'whence', 'whereis', 'pgrep', 'cmp', 'comm', 'cut', 'uniq', 'nl', 'tac', 'rev', 'shasum', 'sha256sum', 'md5', 'md5sum', 'cksum', 'strings', 'xxd', 'od', 'hexdump', 'tree', 'jq', 'ps', 'lsof'])
/** Programs a guard keeps an agent from, which a program that takes its arguments from its input can be made to run with the word that is refused. */
export const GUARDED_PROGRAMS = new Set(['scrum', 'scrum.sh', 'agency', 'nc', 'ncat', 'socat'])
/** How many shells or evals may stand in one another before the line is no longer read. */
const MOST_SHELL_DEPTH = 3
/** What the reader of words leaves where the substitution of a command stood. */
const SUBSTITUTION_MARK = '$()'
const UNREAD: SimpleCommand = { words: [TOO_DEEP], redirects: [] }

/** The words of the shell's own syntax that stand in front of a command and are not part of it: it is what follows them that runs (`if`, `then`, `else`, `elif`, `do`, `while`, `until`, `!`, `{`). */
const COMMAND_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{'])

/** Whether a word in front of a command sets a variable (`a=1`, `a+=1`, `a[0]=1`): the program stands behind it. */
export const isAssignment = (word: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/.test(word)

/** Whether a command is named by an expansion (`$X`, `${X}`, `$(...)`, a backtick), so that what it runs is not in the text. */
const isNamedByExpansion = (command: SimpleCommand): boolean => (unwrap(command.words).rest[0] ?? '').startsWith('$')
export const nonOptions = (words: readonly string[]): readonly string[] => words.filter((word) => !word.startsWith('-'))

/** In zsh a word that starts with `=` is the path of the program it names (`=tee` stands for the path of `tee`), so it names that program. */
export const programWord = (word: string): string => (/^=[A-Za-z_]/.test(word) ? word.slice(1) : word)

/** The letters of `xargs` that take a value, stuck to them or in the next word, and its long options that take the next word. */
const XARGS_VALUED = 'IJnPLsdEaSR'
const XARGS_LONG_VALUED = new Set(['--arg-file', '--delimiter', '--max-args', '--max-chars', '--max-procs', '--process-slot-var'])

/** One option of `xargs`, whose letters may stand together (`-0I{}`): how many words it takes, and the mark it names. */
function xargsOption(word: string, next: string | undefined): { readonly length: number; readonly marks: readonly string[] } {
  // A program behind `xargs` (`nice`) is no option, whatever its letters are.
  if (!/^-|[$`{]/.test(word)) return { length: 1, marks: [] }
  if (word.startsWith('--')) {
    if (word === '--replace') return { length: 1, marks: ['{}'] }
    return { length: XARGS_LONG_VALUED.has(word) ? 2 : 1, marks: word.startsWith('--replace=') ? [word.slice('--replace='.length)] : [] }
  }
  for (let at = 1; at < word.length; at += 1) {
    const letter = word[at] as string
    const rest = word.slice(at + 1)
    // An expansion or braces among the letters can name any mark.
    if (letter === '$' || letter === '`' || letter === '{') return { length: 1, marks: ['$'] }
    if (letter === 'i') return { length: 1, marks: [rest === '' ? '{}' : rest] }
    if (XARGS_VALUED.includes(letter)) return { length: rest === '' ? 2 : 1, marks: letter === 'I' || letter === 'J' ? [rest === '' ? (next ?? '') : rest] : [] }
  }
  return { length: 1, marks: [] }
}

/** Whether a program in front of a command runs one here: `cmake` does for one of its jobs, and does the others itself. */
const startsACommand = (words: readonly string[], at: number): boolean => toolOf(words[at] as string) !== 'cmake' || (words[at + 1] === '-E' && words[at + 2] === 'chdir')

/** Whether the option takes the word behind it unless that word starts with a dash (`dotenv -c production`). */
const hasOptionalValue = (wrapper: string, words: readonly string[], at: number): boolean => wrapper === 'dotenv' && words[at] === '-c' && !(words[at + 1] ?? '-').startsWith('-')

/** What a command is, once what runs it is taken off: the assignments in front of it, the words of the shell's syntax (`if`, `then`, `{`), `sudo`, `env`, `nohup` and the like; and which of those stood in front. */
export function unwrap(words: readonly string[]): { readonly rest: readonly string[]; readonly wrappers: ReadonlySet<string> } {
  // The position moves along `words`, and the rest is cut out once at the end: cutting it again for each wrapper or assignment takes time that grows with the square of their number.
  let at = 0
  const wrappers = new Set<string>()
  while (at < words.length) {
    const first = programWord(words[at] as string)
    if (isAssignment(first) || COMMAND_KEYWORDS.has(first)) at += 1
    // `function name {` and `coproc name {` put a name, and a brace, in front of the commands of the body; `coproc` alone is followed by the command.
    else if (first === 'function') at += words[at + 2] === '{' ? 3 : 2
    else if (first === 'coproc') at += words[at + 2] === '{' ? 3 : 1
    else if (WRAPPERS.has(toolOf(first)) && startsACommand(words, at)) {
      const wrapper = toolOf(first)
      wrappers.add(wrapper)
      const valued = WRAPPERS.get(wrapper) as ReadonlySet<string>
      const from = at + 1
      let start = 0
      while (from + start < words.length) {
        const word = words[from + start] as string
        const isOfXargs = wrapper === 'xargs'
        // The options of `xargs` end at `--`, and a minus sign alone is its command.
        if (isOfXargs && word === '--') {
          start += 1
          break
        }
        if (isOfXargs && word === '-') break
        if (word.startsWith('-') && isOfXargs) start += xargsOption(word, words[from + start + 1]).length
        else if (word.startsWith('-')) start += PAIR_OPTIONS.get(wrapper)?.has(word) === true ? 3 : valued.has(word) || takesNextByForm(wrapper, word) || hasOptionalValue(wrapper, words, from + start) ? 2 : 1
        else if (isAssignment(word) || (wrapper === 'timeout' && /^\d+[smhd]?$/.test(word))) start += 1
        else break
      }
      const replaced = OWN_WORD_REPLACED_BY.get(wrapper)
      const own = replaced !== undefined && words.slice(from, from + start).some((word) => replaced.has(word)) ? 0 : (OWN_WORDS.get(wrapper) ?? 0)
      at = Math.min(from + start + own, words.length)
    } else break
  }
  const rest = at === 0 ? words : words.slice(at)
  return { rest: rest.length > 0 && programWord(rest[0] as string) !== rest[0] ? [programWord(rest[0] as string), ...rest.slice(1)] : rest, wrappers }
}

export const effective = (words: readonly string[]): readonly string[] => unwrap(words).rest

/** The commands `find` runs: what follows `-exec`, `-execdir`, `-ok` or `-okdir`, up to its `;` or `+`. */
export function executedByFind(words: readonly string[]): readonly SimpleCommand[] {
  return words.flatMap((word, index): SimpleCommand[] => {
    if (!['-exec', '-execdir', '-ok', '-okdir'].includes(word)) return []
    const rest = words.slice(index + 1)
    const end = rest.findIndex((one) => one === ';' || one === '+')
    return [{ words: end === -1 ? rest : rest.slice(0, end), redirects: [] }]
  })
}

/** The value of an option that takes one, as `-c string`, `--command string` or `--command=string`; null when it is not there. */
function optionValue(words: readonly string[], names: readonly string[]): string | null {
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] as string
    if (names.includes(word)) return words[index + 1] ?? null
    const joined = names.find((name) => name.startsWith('--') && word.startsWith(`${name}=`))
    if (joined !== undefined) return word.slice(joined.length + 1)
    // A short option takes its value stuck to it too: `-Pless`.
    const stuck = names.find((name) => /^-[A-Za-z]$/.test(name) && word.startsWith(name) && word.length > name.length)
    if (stuck !== undefined) return word.slice(stuck.length)
  }
  return null
}

/** A program that runs the code it is given: by its name or by a version of it (`python3.12`, `nodejs`), and in zsh by `=name`, which is the path of the program. */
export const isInterpreter = (name: string): boolean => /^(?:python[\d.]*|node(?:js)?|ruby[\d.]*|perl[\d.]*|php[\d.]*|deno|bun|osascript|lua[\d.]*|[Rr]script)$/.test(usualName(name.replace(/^=/, '')))

/** What a command that is not read by name may run among its words, for a program that puts another in front of a command and is not in the list of those: a shell, a guarded program, or a program that writes. */
const HIDDEN_BEHIND = new Set([...SHELLS, 'eval', 'trap', 'xargs', ...GUARDED_PROGRAMS, ...WRITES_ANY, ...WRITES_LAST, 'dd'])

/** Whether a command runs none of its words: one of the list, by its name alone or in a folder of the system, or the shell's own `cd` and `pushd`, which name one folder. */
function runsNoWord(words: readonly string[]): boolean {
  const program = words[0] ?? ''
  if (program === 'cd' || program === 'pushd') return nonOptions(words.slice(1)).length === 1
  return RUNS_NO_WORD.has(program.replace(/^(?:\/usr)?\/bin\//, ''))
}

/** Whether a command only asks what a name stands for (`command -v sh`): `command` runs nothing then. */
function isLookup(words: readonly string[]): boolean {
  const own = words.slice(words.findIndex((word) => !COMMAND_KEYWORDS.has(word) && !isAssignment(word)))
  return own[0] === 'command' && /^-p?[vV]$/.test(own[own[1] === '-p' ? 2 : 1] ?? '')
}

/** A path that stands as a word of its own at the end of a text of several words. */
const ENDS_WITH_A_PATH_OF_ITS_OWN = /\s(?:~[\w.-]*|\.{1,2})?\/\S*$/

/**
 * Whether a word is a text that only mentions the shell it ends with: read as a command line, it runs no shell, itself or behind what stands in front of a command.
 * A path with a space in the name of a folder is still one path, and is not such a text.
 */
function onlyMentionsAShell(word: string): boolean {
  if (!ENDS_WITH_A_PATH_OF_ITS_OWN.test(word)) return false
  return !simpleCommands(word).some(({ words }) => {
    const rest = effective(words)
    const program = rest.find((one) => !mayStandInFront(one))
    return words.includes(TOO_DEEP) || program === undefined || SHELLS.has(toolAmongArguments(programWord(program)))
  })
}

/** The same commands, where what cannot be read among them counts only if the line can give a name another meaning. */
const unreadIfRenamed = (commands: readonly SimpleCommand[]): readonly SimpleCommand[] => commands.map((one) => (one.words.includes(TOO_DEEP) ? { ...one, isOnlyNamed: true } : one))

/**
 * The commands that follow, in a line of a program that is not known (a modifier of a shell such as `noglob`, `repeat 2`): from the first word that is a program that runs another
 * or a guarded program, and from the first that is an interpreter, each judged as if it were the command itself. An interpreter reads all its words as code, so what stands
 * behind a command that is one is only looked for among the programs that run another.
 */
function behindUnknown(command: SimpleCommand, words: readonly string[]): readonly SimpleCommand[] {
  // The lists that let a line through are compared with the name as it is written: a spelling of the name that is not the tool's is another program.
  const name = basename(words[0] ?? '')
  // The words of a program that shows text, or that writes the files it is given, are names of files: it runs nothing among them.
  if (TEXT_TOOLS.has(name) || WRITES_ANY.has(name) || WRITES_LAST.has(name)) return []
  // The words of a command that runs none are read all the same, since its name may have been given another meaning out of sight (`. ./file; cd sh`), and marked, for a guard that asks what the line runs.
  const isOnlyNamed = runsNoWord(words)
  // What a value or an output puts into a text can be a command of its own, so a text the shell fills in is not taken for one that only mentions a shell.
  const isFilled = (index: number): boolean => command.filled?.includes(index + command.words.length - words.length) === true
  const atHidden = words.findIndex((word, index) => {
    if (index === 0) return false
    const one = toolAmongArguments(programWord(word))
    return HIDDEN_BEHIND.has(one) && !(SHELLS.has(one) && !isFilled(index) && onlyMentionsAShell(word))
  })
  const atInterpreter = isInterpreter(name) ? -1 : words.findIndex((word, index) => {
    if (index === 0) return false
    const one = nameOf(word)
    return !ORDINARY_WORDS.has(one) && isInterpreter(one)
  })
  return [atHidden, atInterpreter, words.findIndex((word, index) => index > 0 && typesInto(word))]
    .filter((at) => at !== -1)
    .map((at) => ({ words: words.slice(at), redirects: command.redirects, ...(command.inputs === undefined ? {} : { inputs: command.inputs }), ...(isOnlyNamed ? { isOnlyNamed } : {}) }))
}

/** The string a `trap` runs when its signal comes: its first word once `--` is taken off. None for a reset (a signal alone, or `-` for the action). */
function trapString(arguments_: readonly string[]): string | null {
  const words = arguments_.filter((word) => word !== '--')
  if (words.length < 2 || words[0] === '-') return null
  return words[0] as string
}

/** The callback of `mapfile -C` and `readarray -C` and the command of `complete -C`, which the shell runs: `-C text` or `-Ctext`. */
function callbackOf(arguments_: readonly string[]): string | null {
  const found = arguments_.findIndex((word) => word === '-C' || (/^-[A-Za-z]*C./.test(word) && !word.startsWith('--')))
  if (found === -1) return null
  const word = arguments_[found] as string
  if (word === '-C') return arguments_[found + 1] ?? null
  return word.slice(word.indexOf('C') + 1)
}

/** The string `env -S` splits into a command, wherever `env` stands in the words. The words behind it are given on as they are, so `behind` writes each as one word of a line (`env -S bash -c 'a b'`). */
function envString(words: readonly string[], behind: (word: string) => string = (word) => word): string | null {
  const at = words.findIndex((word) => toolOf(word) === 'env')
  if (at === -1) return null
  const rest = words.slice(at + 1)
  const found = rest.findIndex((word) => /^-[0a-zA-Z]*S/.test(word) || SPLITS_LONG.test(word))
  if (found === -1) return null
  const word = rest[found] as string
  // The letter stands alone, behind others (`-vS`), or with the string stuck to it.
  // The words behind the string are the arguments of its command.
  const isLong = SPLITS_LONG.test(word)
  const isAlone = isLong ? !word.includes('=') : /^-[0a-zA-Z]*S$/.test(word)
  if (isAlone && rest[found + 1] === undefined) return null
  const string = isAlone ? (rest[found + 1] as string) : word.slice(word.indexOf(isLong ? '=' : 'S') + 1)
  // The string may start with options, which are for `env` too.
  return ['env', string, ...rest.slice(found + (isAlone ? 2 : 1)).map(behind)].join(' ')
}
const asOneWord = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/** What `xargs` puts each line in place of, in the options that stand between it and its command. */
export function xargsMarks(words: readonly string[]): readonly string[] {
  const from = words.findIndex((word) => toolOf(programWord(word)) === 'xargs') + 1
  const marks: string[] = []
  for (let at = from; from > 0 && at < words.length; ) {
    const option = xargsOption(words[at] as string, words[at + 1])
    marks.push(...option.marks)
    at += option.length
  }
  return marks.filter((mark) => mark !== '')
}

/** Whether anything stands behind the options of `xargs`: a command, whatever it is called (`!` and `a=b` are names there, not the shell's syntax). */
function hasCommandOfXargs(words: readonly string[]): boolean {
  let at = words.findIndex((word) => toolOf(programWord(word)) === 'xargs') + 1
  while (at < words.length && (words[at] as string).startsWith('-') && words[at] !== '-') {
    if (words[at] === '--') return at + 1 < words.length
    at += xargsOption(words[at] as string, words[at + 1]).length
  }
  return at < words.length
}

/** Whether a word is written as the name of a program: letters in its last part, and no sign that only a mark would have. */
const isWrittenName = (word: string): boolean => /^[\w.~+/][\w.~+/-]*$/.test(word) && /[A-Za-z]/.test(basename(word))

/** What `xargs` runs behind options that an expansion holds (`xargs $O env x`), with the wrappers in front of it. */
function behindHeldOptions(words: readonly string[]): ReturnType<typeof unwrap> {
  const from = words.findIndex((word) => !/^[$`]/.test(word))
  return unwrap(['xargs', ...(from === -1 ? [] : words.slice(from))])
}

/** Whether a mark stands among the options of a shell that `find` runs, with a string behind it: what is put in its place may be the option that takes the string. */
const isMarkOption = (words: readonly string[], marks: readonly string[]): boolean =>
  executedByFind(words).some((one) => {
    const [program, ...rest] = unwrap(one.words).rest
    const at = rest.findIndex((word) => !/^[-+]/.test(word) || marks.includes(word))
    return SHELLS.has(nameOf(program ?? '')) && at !== -1 && marks.some((mark) => (rest[at] as string).includes(mark)) && marks.some((mark) => (rest[at + 1] ?? '').includes(mark))
  })

/** Whether a word is the input of the command itself under the name of a file, or a pattern that can be it. */
const isInputFile = (word: string): boolean => /^(?:(?:\.{0,2}\/+)*(?:dev|proc)\/.*|(?:\.{1,2}\/+)+)?(?:stdin|fd\/+\d+)$/i.test(word) || /^(?:\.{0,2}\/+)*(?:dev|proc)\/.*[*?[]/i.test(word)

/** Whether the file that a shell is given to run is its input: a number alone is one where the working folder is `/dev/fd`. */
const runsInputFile = (arguments_: readonly string[]): boolean => arguments_.some(isInputFile) || /^(?:\.{1,2}\/+)*\d+$/.test(namedFiles(arguments_)[0] ?? '')

/** Whether a shell takes its commands from its input: no string, no script file (or `-s`), so what it runs is in a pipe, a here-document or a here-string. */
export function readsItsInput(arguments_: readonly string[]): boolean {
  if (arguments_.some((word) => word === '--version' || word === '--help' || word === '-V')) return false
  if (arguments_.some((word) => /^-[a-zA-Z]*s[a-zA-Z]*$/.test(word))) return true
  // A word behind `-o` or `--rcfile` is the value of the option, not a file to run.
  return namedFiles(arguments_.filter((word, index) => !/^\+./.test(word) && !/^(?:[-+][A-Za-z]*[oO]|--?(?:rcfile|init-file|emulate))$/.test(arguments_[index - 1] ?? ''))).every((word) => word === '-')
}

/** The words that name a file: the ones that are not options, and not the word `()` that the reader puts where a process substitution stood (its output is the shell's input, not a file). */
const namedFiles = (words: readonly string[]): readonly string[] => nonOptions(words).filter((word) => word !== '()')

/** Whether a word names a file whose content the line does not show: what a process substitution writes (the reader marks it as `()`; `$()` is a substitution of a command). */
const isSubstitutedFile = (word: string): boolean => word.replaceAll('$()', '').includes('()')

/** The command `watch` runs: what is left after its options, one string that its own shell reads. */
function watchString(arguments_: readonly string[]): string | null {
  let index = 0
  while (index < arguments_.length && (arguments_[index] as string).startsWith('-')) index += ['-n', '--interval'].includes(arguments_[index] as string) ? 2 : 1
  return index < arguments_.length ? arguments_.slice(index).join(' ') : null
}

/**
 * The places, among the words behind a shell's name, of the words that may be the string it is told to run: with a `c` among its options (`-c`, `-cx`, `-xce`, `-c -e --`) it is the first word
 * that is not an option. A name of an option (`-o errexit`, `-O extglob`) stands behind the letters or stuck to them, which the shells do not all take the same way, so each word it can be is given.
 */
export function shellStrings(arguments_: readonly string[]): readonly number[] {
  // What stands in front of the first option with a `c` does not matter: it may be an option with a value (`--emulate sh`) or an expansion that is empty.
  const from = Math.max(0, arguments_.findIndex((word) => /^[-+][A-Za-z]*c/.test(word)))
  const lastOf = (skipsNames: boolean): { readonly at: number; readonly hasString: boolean } => {
    let hasString = false
    let at = from
    for (; at < arguments_.length; at += 1) {
      const word = arguments_[at] as string
      if (word === '--' || word === '-') return { at: at + 1, hasString }
      if (!/^[-+]./.test(word)) break
      if (word.startsWith('--')) at += word === '--rcfile' || word === '--init-file' ? 1 : 0
      else {
        if (word.includes('c')) hasString = true
        if (skipsNames) at += (word.match(/o/gi) ?? []).length
      }
    }
    return { at, hasString }
  }
  const near = lastOf(false)
  const far = lastOf(true)
  const isAfterOptions = (index: number): boolean => (near.hasString || far.hasString) && index >= Math.min(near.at, far.at) && index <= Math.max(near.at, far.at)
  // A word in front of the options can be one the shell drops (`sh{,x} -c`): what stands directly behind a `-c` is a string wherever it is.
  const behindFlag = arguments_.findIndex((word) => /^-[a-z]*c$/.test(word)) + 1
  return arguments_.flatMap((_, index) => (isAfterOptions(index) || (behindFlag > 0 && index === behindFlag) ? [index] : []))
}

/** A string whose commands include one that an expansion names holds a command that the text does not show. */
const unlessDynamic = (found: readonly SimpleCommand[]): readonly SimpleCommand[] => (found.some(isNamedByExpansion) ? [...found, UNREAD] : found)

/** Commands that a tool starts in a process of its own, marked with the text it was given: what they set is set for them alone. */
const apart = (text: string, commands: readonly SimpleCommand[]): readonly SimpleCommand[] => commands.map((one) => ({ ...one, isApart: one.isApart ?? text }))

/** What a tool is given to run gets the answer of a string given to `eval`: a program that the line does not show can be any. */
function givenToRun(command: SimpleCommand, depth: number, isShellUsed: boolean, writeShown: (text: string) => string): readonly SimpleCommand[] {
  const { rest: words, wrappers } = unwrap(command.words)
  const marks = [...(wrappers.has('xargs') ? xargsMarks(command.words.slice(0, command.words.length - words.length)) : []), ...(toolOf(words[0] ?? '') === 'find' ? ['{}'] : [])]
  return toolRunLines(toolOf(words[0] ?? ''), words.slice(1), command.words, isShellUsed).flatMap((line) => {
    const text = writeShown(line)
    const found = depth >= MOST_SHELL_DEPTH ? [UNREAD] : unlessDynamic(allCommands(text, depth + 1, NO_ALIASES, true))
    return apart(text, [...found, ...(marks.some((mark) => text.includes(mark)) ? [UNREAD] : [])])
  })
}

/** What one command hands on, read from its words (`depth` counts the shells and evals it stands in). */
function handedOn(command: SimpleCommand, depth: number, aliases: Aliases = NO_ALIASES): readonly SimpleCommand[] {
  const { rest: words, wrappers } = unwrap(command.words)
  const name = toolOf(words[0] ?? '')
  const arguments_ = words.slice(1)
  const isTooDeep = depth >= MOST_SHELL_DEPTH
  const inner = (text: string): readonly SimpleCommand[] => (isTooDeep ? [UNREAD] : allCommands(text, depth + 1))
  const again = (found: readonly SimpleCommand[]): readonly SimpleCommand[] => found.flatMap((one) => (isTooDeep ? [UNREAD] : [one, ...handedOn(one, depth + 1, aliases)]))
  // A text that the shell itself reads, where the aliases of the line hold.
  const readHere = (text: string): readonly SimpleCommand[] => (isTooDeep ? [UNREAD] : allCommands(text, depth + 1, aliases))
  const string = envString(command.words)
  const stringWithWords = envString(command.words, asOneWord)
  // `flock lockfile -c command` runs its string in a shell.
  const flockAt = command.words.findIndex((word) => nameOf(word) === 'flock')
  const flockString = wrappers.has('flock') && flockAt !== -1 ? optionValue(command.words.slice(flockAt + 1), ['-c', '--command']) : null
  // A string whose commands include one that an expansion names (`sh -c "$X"`, `eval "$(...)"`) holds a command that the text does not show: it is unreadable, like a shell that reads its input.
  // A name that is not the tool's own may be another program here, so what stands among its words is read as well.
  const ofAnotherName = (): readonly SimpleCommand[] => (nameOf(words[0] ?? '') === name && !ADDED_SHELLS.has(name) ? [] : again(behindUnknown(command, words)))
  // The same holds for a string that the shell fills in before it hands it on: what a value or an output adds to it (`bash -c "true $X"`) can be a command of its own.
  const behind_ = command.words.length - words.length
  const isFilled = (index: number): boolean => command.filled?.includes(index + behind_) === true
  // A shell can stand anywhere behind another program (`find -exec sh -c`, `arch sh -c`), with its string filled in all the same.
  const isAnyShellFilled = command.filled !== undefined && command.words.some((word, index) => SHELLS.has(nameOf(programWord(word))) && shellStrings(command.words.slice(index + 1)).some((at) => command.filled?.includes(index + 1 + at)))
  // `eval` behind a word that runs what follows it (`noglob`, `repeat 2`, an empty expansion); a tool that shows text only names it.
  const isEvalFilled = command.filled !== undefined && !TEXT_TOOLS.has(basename(words[0] ?? '')) && command.words.some((word, index) => nameOf(word) === 'eval' && command.filled?.some((at) => at > index) === true)
  // `xargs` puts each line it reads in place of its mark, wherever the mark stands in a string that a shell is told to run: what it reads is then part of a command line.
  // `find` puts the name of each file in place of `{}` in the same way.
  const ofXargs = wrappers.has('xargs') ? xargsMarks(command.words.slice(0, behind_)) : []
  const marks = name === 'find' ? [...ofXargs, '{}'] : ofXargs
  // A mark that an expansion holds, options of `xargs` that one holds, and a program that is left to come from the input (`xargs env`).
  const isHeld = wrappers.has('xargs') && (marks.some((mark) => /[$`]/.test(mark)) || /^[$`]/.test(words[0] ?? ''))
  // Any word may be the mark then: what stands where the program does is taken for one when it is not written as a name.
  // Behind `--` the options have ended, so the first word is the program.
  const held = !isHeld ? null : command.words[behind_ - 1] === '--' ? { rest: words, wrappers } : behindHeldOptions(words)
  const isMarkUnknown = isHeld && ((held !== null && !(held.rest.length === 0 ? held.wrappers.size === 1 : isWrittenName(held.rest[0] as string))) || envString(command.words) !== null || command.words.some((word) => SHELLS.has(nameOf(programWord(word))) || GUARDED_PROGRAMS.has(nameOf(programWord(word)))))
  const isProgramRead = wrappers.has('xargs') && words.length === 0 && hasCommandOfXargs(command.words)
  const isMarkInString = marks.length > 0 && !TEXT_TOOLS.has(basename(words[0] ?? '')) && command.words.some((word, index) => SHELLS.has(nameOf(programWord(word))) && shellStrings(command.words.slice(index + 1)).some((at) => marks.some((mark) => (command.words[index + 1 + at] ?? '').includes(mark))))
  const hasMark = (word: string): boolean => marks.some((mark) => word.includes(mark))
  // The mark as the program, as the subcommand of a guarded one, or in a string of `env -S`.
  const isMarkRun = marks.length > 0 && (hasMark(words[0] ?? '') || isMarkOption(command.words, marks) || (string !== null && hasMark(string)) || (GUARDED_PROGRAMS.has(name) && arguments_.filter((word, index) => (!word.startsWith('-') || hasMark(word)) && !(arguments_[index - 1] ?? '').startsWith('--')).slice(0, 1).some(hasMark)))
  const innerOf = (text: string): readonly SimpleCommand[] => [...inner(text), ...(hasMark(text) ? [UNREAD] : []), ...(command.filled?.some((index) => (command.words[index] ?? '').includes(text) || text.includes(command.words[index] ?? '')) === true ? [UNREAD] : [])]
  const viaEnv = [...(isAnyShellFilled || isEvalFilled || isMarkInString || isMarkRun || isMarkUnknown || isProgramRead ? [UNREAD] : []), ...(string === null ? [] : innerOf(string)), ...(stringWithWords === null ? [] : innerOf(stringWithWords)), ...(flockString === null ? [] : innerOf(flockString)), ...(wrappers.has('bwrap') ? handedPathLines('bwrap', command.words).flatMap(inner) : [])]
  if (SHELLS.has(name)) {
    // Braces with a list put other words in their place, so which one is the string is not in the text. Without an option there is none (`bash {a,b}.sh`).
    const isListed = (word: string, index: number): boolean => /\{.*(?:,|\.\.).*\}/s.test(word) && command.expanding?.includes(index + 1 + behind_) === true
    if (arguments_.some(isListed) && arguments_.some((word) => /^(?:[-+]|.*\{.*[-+])/s.test(word))) return [...viaEnv, UNREAD]
    const strings = shellStrings(arguments_)
    const asStrings = strings.flatMap((at) => unlessDynamic(inner(arguments_[at] as string)))
    // Whether the string is there for certain: not where the letters behind an `o` may be the name of an option (`-onoclobber`), nor with an `s`, which dash puts before the `c`, nor with a `+c`, which takes the `c` away in ksh, nor where it is left to come (from `xargs`). The shell may read its input then.
    const isCertain = !arguments_.slice(0, strings.at(-1)).some((word) => /^(?:-[A-Za-z]*(?:s|[oO][A-Za-z])|\+[A-Za-z]*c)/.test(word)) && !shellStrings([...arguments_, 'next']).includes(arguments_.length)
    if (strings.length > 0 && isCertain && !arguments_.slice(0, strings[0]).some(isSubstitutedFile)) return [...viaEnv, ...asStrings, ...ofAnotherName()]
    // An option that an expansion holds may be `-c`: a word behind it is then the string. And ksh runs a word that is no file it finds as a command line.
    const behindOption = (arguments_[0] ?? '').startsWith('$') || hasMark(arguments_[0] ?? '') ? arguments_.slice(1, 4).flatMap(inner) : []
    const asLines = /^ksh/.test(name) ? namedFiles(arguments_).filter((word) => /\s|\$/.test(word)).flatMap(inner) : []
    const isLineFilled = /^ksh/.test(name) && isFilled(arguments_.indexOf(namedFiles(arguments_)[0] ?? '') + 1)
    return [...viaEnv, ...asStrings, ...behindOption, ...asLines, ...(isLineFilled || readsItsInput(arguments_) || runsInputFile(arguments_) || command.inputs !== undefined || arguments_.some(isSubstitutedFile) ? [UNREAD] : []), ...ofAnotherName()]
  }
  if (name === 'find') {
    const executed = executedByFind(words)
    // The file that `find` names, as the program that runs: it can be any.
    return [...viaEnv, ...(executed.some((one) => (unwrap(one.words).rest[0] ?? '').includes('{}')) ? [UNREAD] : []), ...again(executed), ...ofAnotherName()]
  }
  if (name === 'eval') return [...viaEnv, ...unlessDynamic(readHere(arguments_.join(' '))), ...(arguments_.some((_, index) => isFilled(index + 1)) ? [UNREAD] : [])]
  if (name === 'trap') {
    const text = trapString(arguments_)
    return [...viaEnv, ...(text === null ? [] : [...innerOf(text), ...(aliases === NO_ALIASES ? [] : readHere(text))])]
  }
  if (name === 'mapfile' || name === 'readarray' || name === 'complete') {
    const text = callbackOf(arguments_)
    return [...viaEnv, ...(text === null ? [] : innerOf(text))]
  }
  if (name === 'script' || name === 'su' || name === 'runuser') {
    // On macOS the command stands behind the name of the file (`script -q file sh -ic '…'`).
    const behindFile = name === 'script' ? scriptWords(arguments_).commands : []
    return [...viaEnv, ...commandStrings(arguments_).flatMap(innerOf), ...again(behindUnknown(command, words)), ...again(behindFile.map((one) => ({ ...command, words: one, redirects: [] })))]
  }
  if (name === 'man') {
    const text = optionValue(arguments_, ['-P', '--pager'])
    return [...viaEnv, ...(text === null ? [] : innerOf(text))]
  }
  if (name === 'git') return [...viaEnv, ...gitCommandLines(arguments_).flatMap(innerOf)]
  const programOptions = PROGRAM_OPTIONS.get(name)
  if (programOptions !== undefined) {
    const program = optionValue(arguments_, programOptions)
    const first = nameOf((program ?? '').trim().split(/\s+/)[0] ?? '')
    return [...viaEnv, ...(GUARDED_PROGRAMS.has(first) || SHELLS.has(first) ? [UNREAD] : []), ...ofAnotherName()]
  }
  if (name === 'watch') {
    const text = watchString(arguments_)
    return [...viaEnv, ...(text === null ? [] : innerOf(text))]
  }
  if (PARALLELS.has(name)) return [...viaEnv, ...parallelRuns(name, arguments_, again, inner)]
  if (wrappers.has('xargs') && GUARDED_PROGRAMS.has(name) && nonOptions(arguments_).length === 0) return [...viaEnv, UNREAD]
  // A shell that takes its commands from a process substitution (the reader marks it as a word `()`) leaves `source` and `.` with nothing to read.
  if ((name === 'source' || name === '.') && (namedFiles(arguments_).length === 0 || arguments_.some(isSubstitutedFile) || runsInputFile(arguments_))) return [...viaEnv, UNREAD]
  // The same behind a word that runs what follows it (`noglob . /dev/stdin`).
  if (!TEXT_TOOLS.has(basename(words[0] ?? '')) && words.some((word, index) => index > 0 && (word === 'source' || word === '.') && isInputFile(words[index + 1] ?? ''))) return [...viaEnv, UNREAD]
  const opened = commandOpened(words)
  const inputs = [...(command.inputs ?? []), ...(command.heredocs ?? [])]
  const lines = [...transferLines(name, [...transferTexts(name, arguments_), ...inputs]).flatMap((line) => apart(line, inner(line))), ...[...optionCommandLines(name, arguments_, GUARDED_PROGRAMS), ...linesTypedBy(words, inputs), ...linesOfTerminal(words), ...linesOfEditor(words, inputs)].flatMap(inner), ...packageLines(name, arguments_).flatMap(innerOf), ...(opensPackageShell(name, arguments_) ? [UNREAD] : []), ...(opened === null ? [] : again([{ words: opened, redirects: [] }]))]
  const behind = behindUnknown(command, words)
  const read = again(behind)
  const isOnlyNamed = behind.some((one) => one.isOnlyNamed === true)
  if (depth === 0 && isOnlyNamed) return [...viaEnv, ...lines, ...onlyNamed(read)]
  // What `ssh` runs is the line it hands over, which is read above: the words here add nothing to what cannot be read in it.
  return [...viaEnv, ...lines, ...(isOnlyNamed || (name === 'ssh' && handsOverItsWords(arguments_)) ? unreadIfRenamed(read) : read)]
}

/**
 * The commands read behind a command that runs none of its words: they are there only for a name with another meaning, so each says so. In a string for another shell they do not:
 * what that shell loads first is not in the text.
 */
const onlyNamed = (commands: readonly SimpleCommand[]): readonly SimpleCommand[] => commands.map((one): SimpleCommand => ({ ...one, isOnlyNamed: true }))

/** The program a tool is told to run in an option's value (`rg --pre`, `sort --compress-program`), when it is a guarded program or a shell: its arguments cannot be told. */
const PROGRAM_OPTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['rg', ['--pre']],
  ['sort', ['--compress-program']],
])

/** What `parallel` runs: the commands of each line it makes, and its words as one command (another program of that name gives them to it unchanged). A line whose program, or whose part of a guarded program, is left to its input is marked as unread. */
function parallelRuns(
  name: string,
  arguments_: readonly string[],
  again: (found: readonly SimpleCommand[]) => readonly SimpleCommand[],
  inner: (text: string) => readonly SimpleCommand[],
): readonly SimpleCommand[] {
  const { files, values, isInputRead } = readBy(name, arguments_)
  const template = templateOf(name, arguments_)
  // A file of whole lines is a script by another name, which is let through as one.
  const lines = linesOfParallel(name, arguments_, isInputRead || (files.length > 0 && template.length > 0) ? [UNTOLD] : [])
  if (lines === null) return [UNREAD]
  const found = lines.flatMap(inner)
  const isLeftToInput = found.some(({ words }) => {
    const { rest } = unwrap(words)
    return rest[0] === UNTOLD || (GUARDED_PROGRAMS.has(nameOf(rest[0] ?? '')) && nonOptions(rest.slice(1))[0]?.includes(UNTOLD) === true)
  })
  const program = nameOf(template[0] ?? '')
  const isKept = values.length > 0 || GUARDED_PROGRAMS.has(program) || SHELLS.has(program)
  const asOne = template.length === 0 || !isKept ? [] : again([{ words: [...template, ...values], redirects: [] }])
  return [...found, ...(isLeftToInput ? [UNREAD] : []), ...asOne]
}

/** More words than this that may each be the program, and the line is not read; and the most text that is read again for them, so that a long line is judged in the time a hook has. */
const MOST_LIKE_ASSIGNMENTS = 16
const MOST_READ_AGAIN = 100_000

/** The places of the words in front of a command that look like assignments and may be files: `'f+=a/t' go` runs the file `t` of the folder `f+=a`, and the reader does not keep the quotes. */
function placesLikeAssignments(command: SimpleCommand): readonly number[] {
  const front = command.words.length - unwrap(command.words).rest.length
  if (front === command.words.length) return []
  return command.words.slice(0, front).flatMap((word, index) => (word.includes('/') && isAssignment(word) && !/^\w+=/.test(word) ? [index] : []))
}

/** The commands of a line once more for each word that looks like an assignment and may be the program: `./` in front of it says the same file and is no assignment. */
function behindQuotedAssignments(commands: readonly SimpleCommand[]): readonly SimpleCommand[] {
  const found = commands.map((command) => ({ command, places: placesLikeAssignments(command) })).filter(({ places }) => places.length > 0)
  const again = found.reduce((sum, { command, places }) => sum + places.length * command.words.reduce((length, word) => length + word.length + 1, 0), 0)
  if (again > MOST_READ_AGAIN || found.some(({ places }) => places.length > MOST_LIKE_ASSIGNMENTS)) return [UNREAD]
  return found.flatMap(({ command, places }) => places.map((place) => ({ ...command, words: command.words.map((word, index) => (index === place ? `./${word}` : word)) })))
}

/**
 * What a command hands on, in the place it runs in: the folder of the group or the substitution that the command stands in, or the one that an option of it gives. `at` keeps the groups
 * of one text apart from those of another and of the line, which the reader counts from one again. `opened` are the folders of the windows that the line opens, for what is typed into one.
 */
function startedFrom(command: SimpleCommand, at: number, found: readonly SimpleCommand[], opened: readonly string[] = []): readonly SimpleCommand[] {
  if (found.length === 0) return found
  const outer = command.scope === undefined || command.scope.length === 0 ? [] : [...command.scope, 'text']
  const folders = [...new Set([...foldersItStartsIn(command.words), ...opened])]
  const place = folders.length === 0 ? outer : [...outer, `${at}option`]
  const moves = folders.map((folder): SimpleCommand => ({ words: ['cd', folder], redirects: [], scope: place }))
  return [...moves, ...found.map((one): SimpleCommand => {
    const [first, ...inner] = one.scope ?? []
    return { ...one, scope: [...place, ...(first === undefined ? [] : [`${at}/${first}`, ...inner])] }
  })]
}

/**
 * Whether a command keeps its input from what it runs: `xargs` where it reads its words from there, a program that opens a window, and an editor, `osascript` or `expect` that is given its
 * code there. One that has its code in its words may hand its input on (`interact` of `expect`).
 */
function readsInputItself(command: SimpleCommand): boolean {
  const { rest, wrappers } = unwrap(command.words)
  if (wrappers.has('xargs')) return !command.words.some((word) => /^(?:-[A-Za-z0]*a|--arg-file)/.test(word))
  if (typesInto(rest[0] ?? '')) return true
  const linesIn = (texts: readonly string[]): number => linesOfEditor(rest, texts).length + linesTypedBy(rest, texts).length
  const texts = [...(command.inputs ?? []), ...(command.heredocs ?? [])]
  return texts.length > 0 && linesIn(texts) > linesIn([])
}

/** The commands in a text that a command makes the shell itself read (`eval`, `trap`), and in the texts of those. */
function readByTheShell(command: SimpleCommand, depth = 0): readonly SimpleCommand[] {
  const [name = '', ...arguments_] = effective(command.words)
  const text = name === 'eval' ? arguments_.join(' ') : name === 'trap' ? trapString(arguments_) : null
  return text === null || depth >= MOST_SHELL_DEPTH ? [] : simpleCommands(text).flatMap((one) => [one, ...readByTheShell(one, depth + 1)])
}

/** What an editor or `expect` that is given an input runs with the same input. */
function startedOnInput(command: SimpleCommand, depth: number): readonly SimpleCommand[] {
  const words = effective(command.words)
  const texts = [...(command.inputs ?? []), ...(command.heredocs ?? [])]
  const lines = [...editorLinesOnInput(words, texts), ...expectLinesOnInput(words, texts)]
  return depth >= MOST_SHELL_DEPTH ? [] : [...new Set(lines)].flatMap((line) => allCommands(line, depth + 1))
}

/** The commands a line runs, with the ones it hands on to read too. The aliases are those that hold where the line stands. */
export function allCommands(source: string, depth = 0, outer: Aliases = NO_ALIASES, isOfTool = false): readonly SimpleCommand[] {
  const read = simpleCommands(source, depth).map(asNamedProgram)
  const inTexts = read.map((command) => readByTheShell(command))
  const aliases = aliasesOf([...read, ...inTexts.flat()], outer, effective)
  const byAlias = read.map((command) => behindAlias(command, aliases))
  const written = read.map((command, at): SimpleCommand => ([...(inTexts[at] ?? []), ...(byAlias[at] ?? [])].some(setsInput) ? { ...command, isInputSet: true } : command))
  const typed = typedInTurn(written.map(({ words }) => effective(words)))
  const typing = written.filter(({ words }) => typesInto(effective(words)[0] ?? ''))
  const windows = [...new Set(written.flatMap(({ words }) => foldersItStartsIn(words)))]
  if (typing.length * windows.length > MOST_READ_AGAIN) return [...written, UNREAD]
  const inWindows = (words: readonly string[]): readonly string[] => (typesInto(effective(words)[0] ?? '') ? windows : [])
  const ofTyped = typed === null || depth >= MOST_SHELL_DEPTH ? [] : startedFrom({ words: [], redirects: [] }, -1, allCommands(typed, depth + 1), windows)
  // A command that is read out of another one reads what that one reads, and stands away from the pipe of it.
  const asFedBy = (line: readonly SimpleCommand[], at: number) => (one: SimpleCommand): SimpleCommand => ({ ...one, isFed: true, ...(isPipedTo(line, at) ? { isFedByPipe: true as const } : {}) })
  const fed = (at: number, found: readonly SimpleCommand[]): readonly SimpleCommand[] => (found.length > 0 && fedAt(written, at).atAll ? found.map(asFedBy(written, at)) : found)
  const otherwise = written.flatMap((command, at) => fed(at, [...namedOtherwise(command), ...(byAlias[at] ?? [])]))
  const commands = [...written, ...otherwise, ...behindQuotedAssignments(written), ...ofTyped]
  const asLookedUp = (command: SimpleCommand, found: readonly SimpleCommand[]): readonly SimpleCommand[] => {
    if (!isLookup(command.words)) return found
    return depth === 0 ? onlyNamed(found) : unreadIfRenamed(found)
  }
  const handedAll = commands.map((command) => asLookedUp(command, handedOn(command, depth, aliases)))
  // What the tools of the commands are given to run is read once all the commands are known: a value is shown where the whole line gives it one text. A line inside another one is read with that one.
  const isToolsRead = depth === 0 || isOfTool
  const inOrder = commands.flatMap((command, at) => [command, ...(handedAll[at] as readonly SimpleCommand[])])
  const writeShown = writingShown(source, inOrder)
  const isShellUsed = usesTheShell(source)
  const toolsOf = (command: SimpleCommand): readonly SimpleCommand[] => (isToolsRead ? asLookedUp(command, givenToRun(command, depth, isShellUsed, writeShown)) : [])
  const handed = (command: SimpleCommand, at: number): readonly SimpleCommand[] => [...toolsOf(command), ...(handedAll[at] as readonly SimpleCommand[]).flatMap((one) => [one, ...toolsOf(one)])]
  const givesInput = (command: SimpleCommand, at: number): boolean => fedAt(commands, at).atAll && !readsInputItself(command)
  // The commands that stand in a text where the shell works out a number or the name of an element are run by it there.
  const isWorkedOutLater = hasNumbers(source) || commands.some((command) => worksOutNumbers(command.words))
  const ofNumbers = (command: SimpleCommand): readonly SimpleCommand[] => {
    const { bodies, isUnread } = inNumberPlaces([...command.words, ...command.redirects, ...(command.inputs ?? [])], isWorkedOutLater)
    if (bodies.length === 0 && !isUnread) return []
    if (depth >= MOST_SHELL_DEPTH) return [UNREAD]
    return [...bodies.flatMap((body) => allCommands(body, depth + 1, aliases)), ...(isUnread ? [UNREAD] : [])]
  }
  return [...commands, ...commands.flatMap((command, at) => {
    const found = startedFrom(command, at, [...handed(command, at), ...ofNumbers(command)], inWindows(command.words))
    const onInput = fedAt(commands, at).atAll ? startedFrom(command, at, startedOnInput(command, depth)) : []
    const asFed = asFedBy(commands, at)
    return [...(found.length > 0 && givesInput(command, at) ? found.map(asFed) : found), ...onInput.map(asFed)]
  })]
}

/** The commands a command may be besides what its program's word says (an empty expansion in the word, a default, braces): the same command with each of the other words in the program's place. */
function namedOtherwise(command: SimpleCommand): readonly SimpleCommand[] {
  const { rest } = unwrap(command.words)
  const behind = command.words.length - rest.length
  const name = rest[0] ?? ''
  // The words behind the program's move when several words stand in its place, and with them the places of those that the shell expands.
  const moved = (places: readonly number[] | undefined, spelling: readonly string[]): readonly number[] => (places ?? []).filter((index) => index !== behind).map((index) => (index < behind ? index : index + spelling.length - 1))
  const others = otherSpellings(name).map((spelling) => ({ ...command, expanding: moved(command.expanding, spelling), filled: [...moved(command.filled, spelling), ...spelling.flatMap((word, index) => (word.includes('$') ? [behind + index] : []))], words: [...command.words.slice(0, behind), ...spelling, ...rest.slice(1)] }))
  return isUnclearName(name) ? [...others, UNREAD] : others
}

/**
 * What can give a name another meaning, whatever the name is and however it is spelled: a definition (`()`, `function`), a table of zsh or bash, the search path, and the commands
 * that define, load or read definitions. Also the files a shell reads before its commands, and a variable named by another (`${(P)x::=...}`).
 */
const GIVES_A_NAME = /\(\s*\)|(?<![\w./-])(?:functions?|(?:dis_)?(?:functions|[gs]?aliases|commands)|BASH_(?:CMDS|ALIASES)|PATH|path|FPATH|fpath|BASH_ENV|ENV|ZDOTDIR)(?![\w./-])|\bHOME=|--(?:rcfile|init-file)\b|\$\{\([^)]*P/
const NAMING_COMMANDS = new Set(['alias', 'hash', 'autoload', 'source', '.', 'functions', 'enable', 'disable', 'zmodload'])
/** Commands that declare: with `f` they load or name functions (`typeset -fu file`), with `n` they give a variable a second name. */
const DECLARES = new Set(['typeset', 'declare', 'local', 'export', 'readonly', 'integer', 'float'])
/** Commands that set the variables they are given the names of. */
const SETS_A_VARIABLE = new Set([...DECLARES, 'read', 'mapfile', 'readarray', 'getopts', 'vared', 'set', 'sysread'])

/** Words that start a compound command, which in zsh may have its commands in the same words. */
const SHORT_FORMS = new Set(['[[', 'if', 'elif', 'while', 'until', 'for', 'foreach', 'repeat', 'case', 'select'])

/** Whether the words of one command can give a name another meaning. */
function givesAName(words: readonly string[]): boolean {
  const name = nameOf(words[0] ?? '')
  const rest = words.slice(1)
  if (NAMING_COMMANDS.has(name)) return true
  if (DECLARES.has(name) && rest.some((word) => /^[-+][A-Za-z]*[fn]/.test(word))) return true
  if (SETS_A_VARIABLE.has(name) && rest.some((word) => /^[^=]*[$`]/.test(word))) return true
  // zsh takes a command right behind the condition or the list (`if [[ a ]] { . file }`), where the reader does not start another.
  if (SHORT_FORMS.has(name) && rest.some((word) => NAMING_COMMANDS.has(nameOf(word)) || SETS_A_VARIABLE.has(nameOf(word)))) return true
  return (name === 'printf' || name === 'print') && rest.some((word, index) => word.startsWith('-v') && /[$`]/.test(word === '-v' ? (rest[index + 1] ?? '') : word))
}

/**
 * Whether the line has anything that can give a name another meaning. The tools that only show text are then not trusted to do so: what stands behind them is read as what stands
 * behind any program. That does not depend on reading which name is given, which has more spellings than a pattern can hold.
 */
export function canRenameTools(source: string, commands: readonly SimpleCommand[]): boolean {
  if (GIVES_A_NAME.test(source.replace(/\\\n/g, ''))) return true
  return commands.some(({ words }) => givesAName(effective(words)) || givesAName(words.slice(words.findIndex((word) => !mayStandInFront(word)))) || (words.includes('env') && words.some((word) => word.startsWith('-P'))) || words.some((word) => GIVES_A_NAME.test(word)))
}

/** The commands that load a program into the shell under a name, or take one of its own away, besides those that give a name. */
const LOADING_COMMANDS = new Set(['enable', 'disable', 'zmodload'])

/** Whether a word may stand in front of a command that the shell itself runs: a modifier of zsh (`noglob`, `repeat 2`), what `unwrap` takes off, an option of those, and a word that may turn out empty. */
export const mayStandInFront = (word: string): boolean =>
  /^(?:noglob|nocorrect|repeat|\d+|[-$].*|)$/s.test(word) || isAssignment(word) || COMMAND_KEYWORDS.has(word) || WRAPPERS.has(toolOf(word))

/** Whether the line has anything that can give the name of a command that runs none of its words another meaning, so that a word of it may be run. */
function canRenameAny(source: string, commands: readonly SimpleCommand[]): boolean {
  const read = commands.flatMap(({ words, redirects }): SimpleCommand[] => {
    // The mark of a substitution reads like the parentheses of a definition.
    const written = words.map((word) => word.replaceAll(SUBSTITUTION_MARK, ''))
    const at = written.findIndex((word) => !mayStandInFront(word))
    return [{ words: written, redirects }, { words: at === -1 ? [] : written.slice(at), redirects }]
  })
  return canRenameTools(source, read) || read.some(({ words }) => LOADING_COMMANDS.has(nameOf(words[0] ?? '')))
}

/**
 * Whether a command line holds something the guards cannot read: a line nested too deeply for the reader of words, or a shell or eval in one another too many times, or a hand-on that the text does not show.
 * An argument with the name of a shell of a command that runs none of its words (`cd scripts/sh`, `stat /bin/sh`) is not run, unless the line has something that can give that command another meaning.
 */
export function isUnreadable(source: string): boolean {
  try {
    return inEitherReading(() => holdsUnread(source), (isFound) => isFound)
  } catch (error) {
    // The same error says that the line can be read in too many ways, which is another answer than that the time of the call has passed.
    if (error instanceof OutOfTime && !isOver()) return true
    throw error
  }
}

function holdsUnread(source: string): boolean {
  const commands = allCommands(source)
  const unread = commands.filter((command) => command.words.includes(TOO_DEEP))
  return unread.some((command) => command.isOnlyNamed !== true) || (unread.length > 0 && canRenameAny(source, commands)) || commands.some((command, at) => isShellStarterFed(commands, at))
}

/** Whether the command at a place is a program that starts a shell, given text on its input that is read there as commands. */
function isShellStarterFed(commands: readonly SimpleCommand[], at: number): boolean {
  const { rest, wrappers } = unwrap((commands[at] as SimpleCommand).words)
  return startsShellOnFedInput(commands, at, rest, wrappers)
}
