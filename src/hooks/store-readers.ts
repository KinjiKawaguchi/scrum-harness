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
export type Line = { readonly isStore: IsStoreFile; /** The state folder or one in it. */ readonly isStoreFolder: IsStoreFile; readonly isOther: IsOtherMeaning; /** The words that the shell puts a value in. */ readonly filled: ReadonlySet<string> }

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

/** The most places at the end of a run of letters from which a path stuck to one of them is looked for. */
const MOST_LETTERS_BEFORE_END = 64

/**
 * Where in a bundle of letters a path may start. Only a letter or a digit is an option, so a value starts no later than behind the first run of them; a path's first name
 * is short, so it starts behind the first letter or near the end of that run. Each place is read from the disk, which is why not every one of them is asked for.
 */
function valueStarts(word: string): readonly number[] {
  const letters = /^-([A-Za-z0-9]+)/.exec(word)?.[1]?.length ?? 1
  const from = Math.max(2, letters - MOST_LETTERS_BEFORE_END + 1)
  return [...new Set([2, ...Array.from({ length: letters + 2 - from }, (_, at) => from + at)])]
}

/**
 * The files a word gives its program: the word, or the value set to its name. In a bundle of letters any letter may be the one that takes the rest of the word.
 */
function filesIn(word: string): readonly string[] {
  const set = /^(?:--?[A-Za-z][\w-]*|[A-Za-z_]\w*)=(.+)$/.exec(word)?.[1]
  if (set !== undefined) return [set].filter(isFileLike)
  if (!/^-[A-Za-z0-9]/.test(word)) return [word].filter(isFileLike)
  const ends = valueStarts(word).map((start) => word.slice(start))
  return ends.filter((end) => end !== '' && isFileLike(end))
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
function findReads(found: readonly string[], line: Line): boolean {
  if (!onlyLooks(found.slice(1))) return false
  const isUnderStore = partsOfFind(found.slice(1)).roots.some((root) => line.isStore(root) || line.isStoreFolder(root))
  const isStore: IsStoreFile = (word) => (isUnderStore && word.includes('{}')) || line.isStore(word)
  return executedByFind(found).every((run) => !givesStoreToOtherProgram(run, run.words, { ...line, isStore }))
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
const isReaderBehind = (name: string, rest: readonly string[]): boolean => RUNS_BEHIND.has(name) && READERS.has(rest[0] ?? '') && !rest.some((word) => /[<>|;&`(]/.test(word))

/** The settings in front of a program that change neither what it runs nor where it writes. */
const HARMLESS_SETTING = /^(?:LANG|LANGUAGE|LC_[A-Z]+|TZ|TERM|COLUMNS|LINES|NO_COLOR|FORCE_COLOR|CLICOLOR|CLICOLOR_FORCE|IFS|NODE_NO_WARNINGS|SCRUM_NAME|SCRUM_STATE_DIR)=/

/** Whether any other setting stands in front of the command: it can make a program that reads run another or write. */
function isSetOtherwise(command: SimpleCommand): boolean {
  const front = command.words.slice(0, command.words.length - effective(command.words).length)
  return front.some((word) => isAssignment(word) && !HARMLESS_SETTING.test(word))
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
  if (name === 'find' || name === 'gfind') return findReads(found, line)
  if (name === 'ssh') return sshReads(rest, command, line)
  return interpreterReads(name, rest, { heredocs: command.heredocs ?? [], filled: line.filled, isStore: line.isStore })
}

/** Whether a command gives a file of the store to a program that is not known to only read it. `found` is the program and its words, without what stands in front. */
export function givesStoreToOtherProgram(command: SimpleCommand, found: readonly string[], line: Line): boolean {
  // A program in front hands on what stands behind its own `--`.
  const own = found[0] === '--' ? found.slice(1) : found
  const [program, ...rest] = own
  if (program === undefined) return false
  const name = program.replace(PROGRAM_FOLDERS, '')
  const isGiven = ((name === 'find' || name === 'gfind') && runsOverStore(own, line)) || gives(fileWords(name, givenItself(name, rest)), line.isStore)
  return isGiven && (isSetOtherwise(command) || line.isOther(program) || !isReading(name, own, command, line))
}
