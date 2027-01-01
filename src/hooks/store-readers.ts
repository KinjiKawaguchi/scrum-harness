/**
 * A file of the harness's store goes only to a program that is known to read it: the list is closed, so that a program the guard does not know writes nothing there,
 * whatever options it has. A list that lets a line through compares a name as it is written (`OTHER_NAMES`): a name in another folder is another program, and so
 * is a name that the line gives a meaning of its own.
 */
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { effective, executedByFind, isAssignment } from './command-reach.ts'
import { partsOfFind } from './find-tests.ts'
import { gitSubcommand } from './git-commands.ts'
import { codeWordsAt, interpreterReads } from './interpreter-readers.ts'
import { CONDITIONAL, readOptions, type Listed } from './listed-options.ts'
import { hasPattern } from './pattern-reach.ts'
import { scriptWords } from './script-words.ts'
import type { SimpleCommand } from './shell-words.ts'
import { MULTIPLEXERS } from './typed-lines.ts'

export { isStoreWord } from './store-word.ts'

/** Whether a word names a file of the store. A file of a repository that has a name of the store's is its own. */
export type IsStoreFile = (word: string) => boolean

/** Whether a name stands for another program in this line: one the line gives a meaning of its own, or a bare name where the line sets the folders that are searched. */
export type IsOtherMeaning = (program: string) => boolean

export function otherMeanings(commands: readonly SimpleCommand[], defined: ReadonlySet<string>): IsOtherMeaning {
  // `PATH=$PATH`, as in front of `env -i`, hands on the folders that are searched already.
  const isPathSet = commands.some((command) => command.words.some((word) => /^(?:PATH|path)\+?=/.test(word) && !/^PATH=\$(?:PATH|\{PATH\})$/.test(word)))
  return (program) => defined.has(program) || (isPathSet && !program.includes('/'))
}

/** What a command of a line is judged by. */
export type Line = { readonly isStore: IsStoreFile; /** The state folder or one in it. */ readonly isStoreFolder: IsStoreFile; /** A pattern that the shell may put a file of the store in the place of. */ readonly isStoreHanded: IsStoreFile; /** Whether the line exports a setting that is not on the closed list. */ readonly isSetEarlier: boolean; readonly isOther: IsOtherMeaning; /** The words that the shell puts a value in. */ readonly filled: ReadonlySet<string> }

export const UNKNOWN_READER_REASON = "a program that is not known to only read is given a file of the harness's store: read the file with cat, head, grep or jq and hand what they print on through a pipe, or copy it elsewhere with cp and work on the copy; the harness's configuration and messages are written by its own commands"

const words = (text: string): ReadonlySet<string> => new Set(text.split(' '))

/** Programs and words of the shell that change no file they are given, whatever their options. */
const READERS = words('cat gcat zcat head tail ls stat gstat wc diff cmp grep egrep fgrep zgrep ggrep jq shasum sha1sum sha256sum sha512sum b2sum md5 md5sum cksum du file dirname basename realpath readlink od hexdump strings nl cut column paste comm join fold tac rev type which test [ [[ echo print printf cd pushd for foreach in select case : true export local declare typeset readonly set unset read mapfile { } ! date sleep pwd seq false whoami id uname expr exit return shift break continue wait popd')

const GIT_READS = words('add commit branch tag grep log diff show status ls-files ls-tree blame rev-parse cat-file check-ignore hash-object config')
/** No `-O`, `--output`, `--ext-diff` or `--textconv`: they write a file or run a program. */
const GIT_OPTIONS: Listed = {
  flags: 'abcdfhilnopqrstuvwzABCDEFHIKNPRUVWZ0123456789',
  valued: 'eGLSm',
  stuck: 'M',
  long: '--abbrev-commit --all --amend --branch --cached --check --deleted --error-unmatch --exclude-standard --exit-code --first-parent --follow --full-name --get --get-all --get-regexp --get-urlmatch --git-dir --graph --ignore-all-space --ignore-space-change --is-inside-work-tree --list --merges --modified --name-only --name-status --no-color --no-index --no-merges --no-patch --no-renames --no-verify --numstat --oneline --others --patch --quiet --reverse --shortstat --show-origin --show-toplevel --stage --staged --stdin --summary --verbose --verify',
  longStuck: '--abbrev --abbrev-ref --color --decorate --find-renames --porcelain --pretty --short --stat --word-diff',
  longValued: '--author --date --diff-filter --format --grep --max-count --message --since --type --unified --until',
}
const GIT_CONFIG_READ = /^(?:--get(?:-all|-regexp|-urlmatch)?|--list|-z*l[lz]*f?)$/
const GIT_CONFIG_OPTIONS: Listed = { flags: 'lz', valued: 'f', long: '--get --get-all --get-regexp --get-urlmatch --list --name-only --show-origin', longValued: '--type' }

/**
 * `git config` reads where an option that reads stands in front of its first operand, or that operand is `get` or `list`: behind a key, such a word is a value that
 * is written.
 */
function configReads(after: readonly string[]): boolean {
  const read = readOptions(after, GIT_CONFIG_OPTIONS, true)
  if (read === null) return false
  const front = after.slice(0, after.length - read.behind.length - read.operands.length)
  return front.some((word) => GIT_CONFIG_READ.test(word)) || /^(?:get|list)$/.test(read.operands[0] ?? '')
}

/** The options `git` may have before its subcommand: any other one can set what git runs. */
const GIT_PLACE = /^(?:-C|--git-dir|--work-tree|--namespace)$/
const GIT_PLAIN = /^(?:--(?:git-dir|work-tree|namespace)=.*|--no-pager|-P|-p|--paginate|--no-replace-objects|--literal-pathspecs|--no-optional-locks|--bare)$/
/** The settings `git -c` may give: none of them names a program. Git compares a key without regard to case. */
const GIT_SETTINGS = words('core.quotepath core.abbrev core.autocrlf color.ui color.diff color.status log.date log.decorate diff.noprefix diff.renames safe.directory user.name user.email commit.gpgsign')

/** The tests and actions of `find` that only look, those that stand alone and those that take a value. */
const FIND_PLAIN = words('-a -and -depth -empty -follow -ls -not -o -or -print -print0 -prune -quit -xdev -E -H -L -P -s -x')
const FIND_VALUED = /^-(?:[acm](?:min|time)|group|i?name|i?path|i?regex|links|maxdepth|mindepth|newer[aBcm]*t?|perm|printf|regextype|size|type|user|wholename)$/
const FIND_RUNS = /^-(?:exec|execdir|ok|okdir)$/

/** The options `ssh` may have in front of its host. */
const SSH_OPTIONS: Listed = { flags: '46aknqtvxCT', valued: 'iloFJp' }

/** The harness's own command file, in the folder the running guard was started from: the command has rules of its own for what it writes. */
const HARNESS_COMMAND = fileURLToPath(new URL('../../bin/scrum', import.meta.url))

/** The folders of the system and of its package managers, where a name is the program it says. */
const PROGRAM_FOLDERS = /^(?:\/usr(?:\/local)?\/s?bin|\/s?bin|\/opt\/(?:homebrew|local)\/s?bin|\/snap\/bin|\/home\/linuxbrew\/\.linuxbrew\/bin|\/etc\/profiles\/per-user\/[\w.-]+\/bin|\/run\/current-system\/sw\/bin)\//

const isHarness = (name: string): boolean => name === 'scrum' || name.replace(/^~(?=\/)/, homedir()) === HARNESS_COMMAND

/** A word with a blank in it is a text, unless it starts as a path; one that starts with `-` is an option. */
const isFileLike = (value: string): boolean => !(/\s/.test(value) && !/^[~/]/.test(value)) && !value.startsWith('-')

/** The most places at the end of a run of option letters from which a path stuck to one of them is looked for. */
const MOST_LETTERS_BEFORE_END = 64

/** The places in front of which a few flags and the option that takes the path stand, however long the path's first name is. */
const PLACES_AT_FRONT = [2, 3, 4, 5, 6, 7, 8]

/**
 * Where in a bundle of options a path may start. An option is a letter, a digit or a sign that starts no path (`-#`), so a value starts no later than behind the first run of
 * those: behind one of the first few, or, where the path's first name is short, near the end of the run. Each place is read from the disk, which is why not every one of them
 * is asked for.
 */
function valueStarts(word: string): readonly number[] {
  const letters = /^-([^/~.$\s=]+)/.exec(word)?.[1]?.length ?? 1
  const from = Math.max(2, letters - MOST_LETTERS_BEFORE_END + 1)
  return [...new Set([...PLACES_AT_FRONT.filter((place) => place <= letters + 1), ...Array.from({ length: letters + 2 - from }, (_, at) => from + at)])]
}

/**
 * The files a word gives its program: the word, or the value set to its name. In a bundle of options any one may be the one that takes the rest of the word, a `=` with it.
 */
function filesIn(word: string): readonly string[] {
  const set = /^(?:--?[A-Za-z][\w-]*|[A-Za-z_]\w*)=(.+)$/.exec(word)?.[1]
  const stuck = /^-[^-]/.test(word) ? valueStarts(word).map((start) => word.slice(start)).filter((end) => end !== '') : []
  const given = set === undefined ? stuck : [set, ...stuck]
  return (given.length === 0 ? [word] : given).filter(isFileLike)
}

const gives = (list: readonly string[], isStore: IsStoreFile): boolean => list.flatMap(filesIn).some(isStore)

/** The words that can give a program a file: not the code an interpreter is given, which is judged as code. */
function fileWords(name: string, rest: readonly string[]): readonly string[] {
  const code = codeWordsAt(name, rest)
  return rest.filter((_, at) => !code.has(at))
}

/** Whether every option in front of the subcommand is one that sets nothing git runs. */
function isPlainGit(options: readonly string[]): boolean {
  const [option, value = '', ...others] = options
  if (option === undefined) return true
  if (GIT_PLACE.test(option)) return isPlainGit(others)
  if (option === '-c') return GIT_SETTINGS.has(value.split('=', 1).join('').toLowerCase()) && isPlainGit(others)
  return GIT_PLAIN.test(option) && isPlainGit(options.slice(1))
}

function gitReads(rest: readonly string[]): boolean {
  const sub = gitSubcommand(rest)
  if (sub === null || !GIT_READS.has(sub.name) || readOptions(sub.after, GIT_OPTIONS) === null) return false
  if (!isPlainGit(rest.slice(0, rest.length - sub.after.length - 1))) return false
  return sub.name !== 'config' || configReads(sub.after)
}

/** Whether each word of `find` outside the commands it runs is a test or an action that only looks. */
function onlyLooks(rest: readonly string[]): boolean {
  const [word, ...others] = rest
  if (word === undefined) return true
  if (FIND_RUNS.test(word)) {
    const end = others.findIndex((one) => one === ';' || one === '+')
    return onlyLooks(end === -1 ? [] : others.slice(end + 1))
  }
  if (FIND_VALUED.test(word)) return onlyLooks(others.slice(1))
  return (!word.startsWith('-') || FIND_PLAIN.has(word)) && onlyLooks(others)
}

/** `find` reads where no test of it writes and each command it runs reads; what it finds under the store is a file of the store. */
function findReads(found: readonly string[], command: SimpleCommand, line: Line): boolean {
  if (!onlyLooks(found.slice(1))) return false
  const isUnderStore = partsOfFind(found.slice(1)).roots.some((root) => line.isStore(root) || line.isStoreFolder(root))
  const isStore: IsStoreFile = (word) => (isUnderStore && word.includes('{}')) || line.isStore(word)
  return executedByFind(found).every((run) => !(isUnderStore && isPutInCode(run)) && !givesStoreToOtherProgram(asHanded(run, command), run.words, { ...line, isStore }))
}

/** What `find` runs is written in the line of `find`: the shell has put the names in the place of its patterns before `find` sees them. */
function asHanded(run: SimpleCommand, command: SimpleCommand): SimpleCommand {
  return { ...run, expanding: run.words.flatMap((word, at) => (isLeftAsWritten(word, command) ? [] : [at])) }
}

const SHELLS = /^(?:ba|da|z|k|a)?sh$/

/** A name that `find` puts inside the code of a shell or an interpreter is read there as code, which the line does not show. */
function isPutInCode({ words: [program = '', ...rest] }: SimpleCommand): boolean {
  const name = program.replace(PROGRAM_FOLDERS, '')
  const text = SHELLS.test(name) ? rest.findIndex((word) => /^-[A-Za-z]*c$/.test(word)) + 1 : 0
  return [...codeWordsAt(name, rest), ...(text === 0 ? [] : [text])].some((at) => rest[at]?.includes('{}') === true)
}

/** `find` hands what it finds in the state folder to each command it runs, whether or not a word of the line is a file of the store. */
const runsOverStore = (found: readonly string[], line: Line): boolean => executedByFind(found).length > 0 && partsOfFind(found.slice(1)).roots.some(line.isStoreFolder)

/** `ssh` writes files that its own options name; the words behind the host are a command of their own. */
function sshReads(rest: readonly string[], command: SimpleCommand, line: Line): boolean {
  const read = readOptions(rest, SSH_OPTIONS, true)
  if (read === null || (read.values.get('o') ?? []).some((value) => /\s/.test(value))) return false
  if (gives(rest.slice(0, rest.length - read.behind.length - 1), line.isStore)) return false
  return !givesStoreToOtherProgram({ ...command, words: read.behind }, read.behind, line)
}

/** A multiplexer types its words to a shell, and `parallel` runs them: where a listed reader stands first, with no sign of a shell behind it, the command only reads. */
const RUNS_BEHIND: ReadonlySet<string> = new Set([...MULTIPLEXERS, 'parallel'])
const isReaderBehind = (name: string, rest: readonly string[]): boolean => RUNS_BEHIND.has(name) && READERS.has(rest[0] ?? '') && !rest.some((word) => /[<>|;&`(]|\{=/.test(word))

/** The settings in front of a program that change neither what it runs nor where it writes. */
const HARMLESS_SETTING = /^(?:LANG|LANGUAGE|LC_[A-Z]+|TZ|TERM|COLUMNS|LINES|NO_COLOR|FORCE_COLOR|CLICOLOR|CLICOLOR_FORCE|IFS|NODE_NO_WARNINGS|SCRUM_NAME|SCRUM_STATE_DIR)=/

/** Whether any other setting stands in front of the command: it can make a program that reads run another or write. */
function isSetOtherwise(command: SimpleCommand): boolean {
  const front = command.words.slice(0, command.words.length - effective(command.words).length)
  return front.some((word) => isAssignment(word) && !HARMLESS_SETTING.test(word))
}

/** The builtins that export a name they are given with `-x`. */
const DECLARES = /^(?:declare|typeset|local|integer|float|readonly)$/

/** The commands that put a value in a name which is a word of its own. */
const FILLS_A_NAME = /^(?:read|mapfile|readarray|printf|getopts|for|select)$/

/**
 * `export`, or `declare -x`, of a setting that is not on the closed list, or the shell told to export all that it sets: programs of the line are given it.
 * The order of the line is not looked at, since a loop or a function may run what is written later first.
 */
export function exportsOtherwise(commands: readonly SimpleCommand[]): boolean {
  const run = commands.map((command) => effective(command.words))
  const all = commands.flatMap((command) => command.words)
  const isOther = (word: string): boolean => isAssignment(word) && !HARMLESS_SETTING.test(word)
  // A name alone exports what the line puts in it elsewhere.
  const isFilled = (name: string): boolean => !HARMLESS_SETTING.test(`${name}=`) && run.some(([program = '', ...rest]) => FILLS_A_NAME.test(program) && rest.includes(name))
  // A name that the shell makes as it runs may be any.
  const isExportedOther = (word: string): boolean => isOther(word) || /^[^=]*\$/.test(word) || isFilled(word) || all.some((one) => isOther(one) && one.startsWith(`${word}=`))
  // `zsh` reads the name of an option in any case and with any `_` in it.
  const isAllExported = run.some(([program = '', ...rest]) => /^set(?:opt)?$/.test(program) && rest.some((word) => /^-[A-Za-z]*a/.test(word) || word.replaceAll('_', '').toLowerCase() === 'allexport'))
  if (isAllExported && all.some(isOther)) return true
  return run.some(([program = '', ...rest]) => (program === 'export' || (DECLARES.test(program) && rest.some((word) => /^-[A-Za-z]*x/.test(word)))) && rest.some(isExportedOther))
}

/** A pattern that stands in quotes is no file that the program is handed: the shell leaves it as it is written, and puts nothing of its own there. */
function isLeftAsWritten(word: string, { words, expanding = [], filled = [] }: SimpleCommand): boolean {
  // The same word may stand in the line both in quotes and outside them: each of its places has to be one that the shell leaves alone.
  return hasPattern(word) && words.includes(word) && words.every((one, at) => one !== word || !(expanding.includes(at) || filled.includes(at)))
}

/** The words a program is given itself: the command `script` runs behind its file is judged as a command of its own. */
const givenItself = (name: string, rest: readonly string[]): readonly string[] => (name === 'script' ? rest.slice(0, rest.length - (scriptWords(rest).commands[0]?.length ?? 0)) : rest)

function isReading(name: string, found: readonly string[], command: SimpleCommand, line: Line): boolean {
  const rest = found.slice(1)
  if (READERS.has(name) || isHarness(name) || isReaderBehind(name, rest)) return true
  const conditional = CONDITIONAL.get(name)
  if (conditional !== undefined) {
    const read = readOptions(rest, conditional.options)
    return read !== null && (conditional.isStillReading?.(read, line.isStore, rest, line.filled) ?? true)
  }
  if (name === 'git') return gitReads(rest)
  if (name === 'find' || name === 'gfind') return findReads(found, command, line)
  if (name === 'ssh') return sshReads(rest, command, line)
  return interpreterReads(name, rest, { heredocs: command.heredocs ?? [], filled: line.filled, isStore: line.isStore })
}

function isGivenStore(name: string, found: readonly string[], command: SimpleCommand, line: Line): boolean {
  const given = fileWords(name, givenItself(name, found.slice(1)))
  // What `find` finds counts where it runs a command, whether or not a word of the line is a file of the store.
  if ((name === 'find' || name === 'gfind') && runsOverStore(found, line)) return true
  return gives(given, line.isStore) || gives(given.filter((word) => !isLeftAsWritten(word, command)), line.isStoreHanded)
}

/** The programs that write no file, run no other program and set nothing in the shell, whatever words they are given or not. */
const ONLY_SHOW = words('cat head tail wc cut grep egrep fgrep ls stat du diff cmp comm join paste column fold nl tac rev od hexdump strings jq basename dirname realpath readlink which pwd cd echo true false : seq id uname whoami')
/** The commands of `git` that only show, with the options that `gitReads` lets through. */
const GIT_SHOWS = words('log show diff status grep ls-files ls-tree blame rev-parse cat-file check-ignore')

/**
 * Whether a line only shows what is there. No value is put into it (`$`, backticks), and in each command of it:
 * - no word is one that the shell expands,
 * - nothing is put out to a file or taken in from one, other than `/dev/null`,
 * - the program stands first, so that nothing hands it words or settings (`xargs`, `env`, a variable in front), and
 * - it is one of the programs above, whether or not it is given a word: any other one may write or run what the line does not show, and a builtin that takes a value may set what a
 *   later program runs.
 */
export function isReadingLine(source: string, commands: readonly SimpleCommand[], isOther: IsOtherMeaning): boolean {
  const onlyShows = ({ words: [program = '', ...rest], expanding = [], redirects, inputs = [], isOnlyNamed }: SimpleCommand): boolean => {
    // A word of a command that runs none of its words is read as a command as well: the command itself is judged here.
    if (isOnlyNamed === true) return true
    if (expanding.length > 0 || [...redirects, ...inputs].some((file) => file !== '/dev/null') || isOther(program)) return false
    const name = program.replace(PROGRAM_FOLDERS, '')
    return name === 'git' ? gitReads(rest) && GIT_SHOWS.has(gitSubcommand(rest)?.name ?? '') : ONLY_SHOW.has(name)
  }
  return !/[$`]/.test(source) && commands.every(onlyShows)
}

/** Whether a command gives a file of the store to a program that is not known to only read it. `found` is the program and its words, without what stands in front. */
export function givesStoreToOtherProgram(command: SimpleCommand, found: readonly string[], line: Line): boolean {
  // A program in front hands on what stands behind its own `--`.
  const own = found[0] === '--' ? found.slice(1) : found
  const [program] = own
  if (program === undefined) return false
  const name = program.replace(PROGRAM_FOLDERS, '')
  const isChanged = isSetOtherwise(command) || line.isSetEarlier || line.isOther(program)
  // What a program of the list is given needs no look where nothing in the line changes what it does: it changes no file.
  if (!isChanged && READERS.has(name)) return false
  return isGivenStore(name, own, command, line) && (isChanged || !isReading(name, own, command, line))
}
