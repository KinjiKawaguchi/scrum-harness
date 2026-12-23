import { isCommandKey, isPlaceKey, lineOfSetting, UNREAD_LINE } from './git-command-keys.ts'
import { optionValues } from './option-programs.ts'

/**
 * The command lines that git runs because of what it is told: a setting given with `-c` or written with `git config`, and the options of its subcommands that hold a
 * program (`rebase --exec`, `fetch --upload-pack`, `submodule foreach`). What is returned is text for the caller to read as a line of shell.
 */

/** Global options of git that take a value, which are not the subcommand. */
const GLOBAL_VALUED = new Set(['-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--attr-source'])

/** The options of a subcommand that take a command line, one list per subcommand. */
const SUBCOMMAND_OPTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['rebase', ['-x', '--exec']],
  ['filter-branch', ['--env-filter', '--tree-filter', '--index-filter', '--parent-filter', '--msg-filter', '--commit-filter', '--tag-name-filter']],
  ['difftool', ['-x', '--extcmd']],
  ['fetch', ['--upload-pack']],
  ['pull', ['--upload-pack']],
  ['clone', ['--upload-pack', '-u']],
  ['ls-remote', ['--upload-pack', '--exec']],
  ['push', ['--receive-pack', '--exec']],
  ['archive', ['--exec']],
  ['grep', ['-O', '--open-files-in-pager']],
  ['send-email', ['--smtp-server', '--to-cmd', '--cc-cmd', '--sendmail-cmd']],
])

/** The line a setting's value stands for: the `!` of an alias taken off. */
const lineOfValue = (value: string): string => (value.startsWith('!') ? value.slice(1) : value)

/** What `--config-env=key=NAME` makes git run: the value is the variable's, which the line does not show, so a key that holds a command stands for a string that an expansion decides. */
function environmentSettingLines(setting: string): readonly string[] {
  const at = setting.indexOf('=')
  if (at === -1 || !(isCommandKey(setting.slice(0, at)) || isPlaceKey(setting.slice(0, at)))) return []
  return [`eval "$${setting.slice(at + 1)}"`]
}

/** The global options of a git line, and what follows them: the subcommand with its arguments, and the lines its `-c` settings make git run. */
function split(arguments_: readonly string[]): { readonly settings: readonly string[]; readonly rest: readonly string[] } {
  const settings: string[] = []
  let index = 0
  for (; index < arguments_.length; index += 1) {
    const word = arguments_[index] as string
    if (!word.startsWith('-')) break
    if (word.startsWith('--exec-path=')) settings.push(UNREAD_LINE)
    else if (word.startsWith('--config-env=')) settings.push(...environmentSettingLines(word.slice('--config-env='.length)))
    else if (word === '--config-env') {
      settings.push(...environmentSettingLines(arguments_[index + 1] ?? ''))
      index += 1
    } else if (GLOBAL_VALUED.has(word)) index += 1
    else if (word === '-c') {
      const setting = arguments_[index + 1] ?? ''
      index += 1
      const at = setting.indexOf('=')
      const key = at === -1 ? setting : setting.slice(0, at)
      const value = at === -1 ? '' : setting.slice(at + 1)
      const line = lineOfSetting(key, value)
      if (line !== null) settings.push(line)
    }
  }
  return { settings, rest: arguments_.slice(index) }
}

/**
 * The subcommand of a git line and the words after it, past the global options (those that take a value, in the form `--option value` as in `--option=value`).
 * Every reading of a git line that needs the subcommand uses this one, so that no two disagree on which word it is. Null when the line has none.
 */
export function gitSubcommand(arguments_: readonly string[]): { readonly name: string; readonly after: readonly string[] } | null {
  const [name, ...after] = split(arguments_).rest
  return name === undefined ? null : { name, after }
}

/** A word as one word of a shell line: left alone when it is plain, otherwise in single quotes. */
const quoted = (word: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`)

/** What follows `foreach` or `run`, up to the end: the command that git runs. `foreach` hands its words to a shell as they are; `run` runs them as the arguments they are. */
function afterWord(words: readonly string[], word: string, isShellLine: boolean): readonly string[] {
  const at = words.indexOf(word)
  if (at === -1 || at + 1 >= words.length) return []
  const rest = words.slice(at + 1)
  return [isShellLine ? rest.join(' ') : rest.map(quoted).join(' ')]
}

/** The options of `git config` that take a value of their own, which are not the key. */
const CONFIG_VALUED = new Set(['-f', '--file', '--blob', '--default', '--type', '--comment'])

/** The words of `git config` that are neither options nor their values: the key and the value, with the `set` of the newer form taken off. */
function configWords(words: readonly string[]): readonly string[] {
  const plain: string[] = []
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] as string
    if (CONFIG_VALUED.has(word)) index += 1
    else if (!word.startsWith('-')) plain.push(word)
  }
  return plain[0] === 'set' ? plain.slice(1) : plain
}

/** What `git config key value` sets, when the key is one git runs. */
function configLines(words: readonly string[]): readonly string[] {
  const [key = '', value = ''] = configWords(words)
  const line = value === '' ? null : lineOfSetting(key, value)
  return line === null ? [] : [line]
}

/** The settings a `git clone` is given with `--config` or `-c` (`key=value`), as the lines git runs because of them. */
function cloneSettingLines(words: readonly string[]): readonly string[] {
  return optionValues(words, ['--config', '-c']).flatMap((setting) => {
    const at = setting.indexOf('=')
    const line = at === -1 ? null : lineOfSetting(setting.slice(0, at), setting.slice(at + 1))
    return line === null ? [] : [line]
  })
}

/** The folder `git init` and `git clone` copy hooks from, given with `--template`: a place whose files are not read, unless it is left out. */
function templateLines(words: readonly string[]): readonly string[] {
  return optionValues(words, ['--template']).filter((place) => place !== '/dev/null').map(() => UNREAD_LINE)
}

/** The command in a URL of the `ext::` transport, which git runs: what follows the transport's name, in a word or in the value of an option. */
function externalTransportLines(words: readonly string[]): readonly string[] {
  return words.flatMap((word) => {
    const found = word.match(/(?:^|=)ext::(.*)$/s)
    return found === null ? [] : [found[1] as string]
  })
}

/** The command lines that a git line hands on, for the caller to read as shell. Empty when there are none. */
export function gitCommandLines(arguments_: readonly string[]): readonly string[] {
  const { settings, rest } = split(arguments_)
  const subcommand = rest[0] ?? ''
  const words = rest.slice(1)
  const options = SUBCOMMAND_OPTIONS.get(subcommand)
  const fromOptions = options === undefined ? [] : optionValues(words, options).map(lineOfValue)
  const fromWords = subcommand === 'submodule' ? afterWord(words, 'foreach', true) : subcommand === 'bisect' ? afterWord(words, 'run', false) : subcommand === 'config' ? configLines(words) : []
  const fromClone = subcommand === 'clone' ? cloneSettingLines(words) : []
  const fromTemplate = subcommand === 'clone' || subcommand === 'init' ? templateLines(words) : []
  return [...settings, ...fromOptions, ...fromWords, ...fromClone, ...fromTemplate, ...externalTransportLines(words)]
}

/** The subcommands of git that only show what is in the repository: none of them has an option that takes a program, and a word after their `--` is a path. */
const PATH_READERS = new Set(['log', 'diff', 'show', 'status', 'blame', 'ls-files', 'ls-tree', 'rev-list', 'shortlog', 'cat-file', 'describe', 'rev-parse', 'diff-tree', 'diff-files', 'diff-index', 'whatchanged'])

/** The options of the subcommands that show changes which make git run a program for the files it shows. */
const PROGRAM_OPTIONS = /^--(?:ext-diff|textconv)(?:=|$)/

/**
 * Where the paths of a git line start in its arguments (the words after the program): the word after the first `--` of a subcommand that only shows what is in the
 * repository. Null when the line has no such place: another subcommand (a name that is not one of them may be an alias, which runs what the user's settings say), a setting
 * given on the line, or an option that has git run a program (an external diff, a conversion of the files).
 */
export function gitPathsFrom(arguments_: readonly string[]): number | null {
  const { rest } = split(arguments_)
  const globals = arguments_.length - rest.length
  if (arguments_.slice(0, globals).some((word) => word === '-c' || word.startsWith('--config-env') || word.startsWith('--exec-path'))) return null
  const subcommand = rest[0]
  if (subcommand === undefined || !PATH_READERS.has(subcommand)) return null
  const dashes = rest.indexOf('--', 1)
  if (dashes === -1 || rest.slice(1, dashes).some((word) => PROGRAM_OPTIONS.test(word))) return null
  return globals + dashes + 1
}
