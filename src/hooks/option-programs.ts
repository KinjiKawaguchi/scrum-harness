import { onDisk } from './disk-names.ts'
import { handedPathLines, parameterLines } from './handed-paths.ts'
import { toolOf } from './tool-names.ts'

/**
 * The command lines that a program is told to run in its options or its words, for programs other than git (which has its own file): `tar --to-command`, `rsync -e`,
 * `ssh -o ProxyCommand=`, the command `ssh` runs on the other side, and the programs whose words are code or commands of their own (an editor, an interpreter, `tmux`).
 * What is returned is text for the caller to read as a line of shell, so that what decides on a command decides on these too.
 */

/** Every value given to one of the options: `--name value`, `--name=value`, `-X value`, `-Xvalue`, and a short option that ends or sits in a cluster (`-avze value`). */
export function optionValues(words: readonly string[], names: readonly string[]): readonly string[] {
  const found: string[] = []
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] as string
    if (word === '--') break
    if (names.includes(word)) {
      if (index + 1 < words.length) found.push(words[index + 1] as string)
      continue
    }
    const joined = names.find((name) => name.startsWith('--') && word.startsWith(`${name}=`))
    if (joined !== undefined) {
      found.push(word.slice(joined.length + 1))
      continue
    }
    if (!/^-[A-Za-z]+/.test(word) || word.startsWith('--')) continue
    const letters = word.slice(1)
    for (const name of names.filter((one) => /^-[A-Za-z]$/.test(one))) {
      const at = letters.indexOf(name[1] as string)
      if (at === -1) continue
      if (at === letters.length - 1) found.push(words[index + 1] ?? '')
      else found.push(letters.slice(at + 1))
      break
    }
  }
  return found.filter((value) => value !== '')
}

/** The programs whose options hold a command line, and which options. */
const LINE_OPTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['tar', ['--to-command', '--use-compress-program', '--rsh-command', '--info-script', '--new-volume-script', '--checkpoint-action', '-I', '-F']],
  ['rsync', ['-e', '--rsh', '--rsync-path']],
  ['scp', ['-S']],
  ['sftp', ['-S']],
  ['fc', ['-e']],
  // The command that runs on the other machine, which the guard reads as it reads one that runs here.
  ['vagrant', ['-c', '--command']],
  ['gcloud', ['--command']],
  ['aws', ['--command']],
  ['fly', ['-C', '--command']],
  ['flyctl', ['-C', '--command']],
  ['eb', ['-c', '--command']],
  ['doctl', ['--ssh-command']],
])

/** The lines behind an option that takes more than one, wherever it stands: its value, and every word up to the next option (`az … --scripts 'line' 'line'`). */
function linesOfList(words: readonly string[], option: string): readonly string[] {
  const further = words.filter((word, at) => {
    const last = words.slice(0, at).findLast((one) => one.startsWith('-')) ?? ''
    return !word.startsWith('-') && (last === option || last.startsWith(`${option}=`))
  })
  return [...new Set([...optionValues(words, [option]), ...further])]
}

/** The programs that read `-o setting`, where the settings that hold a command line are the ones that matter. */
const SETTING_PROGRAMS = new Set(['ssh', 'scp', 'sftp'])

/** The options of `ssh` that take a value, which are not the host and not the command. */
const SSH_VALUED = new Set(['-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w'])

/** Settings of `ssh -o` whose value is a command line, as `ProxyCommand=line` or `ProxyCommand line`. */
const SSH_COMMAND_SETTING = /^(proxycommand|localcommand|knownhostscommand|remotecommand)(?:\s*=\s*|\s+)(.*)$/is

/** Programs whose words are code or commands of their own: any word of theirs that names a program a guard keeps is read as the command it would be. */
const CODE_PROGRAMS = new Set([
  'vim', 'emacs', 'sed', 'awk', 'perl', 'ruby', 'python', 'python2', 'python3', 'node', 'nodejs',
  'deno', 'bun', 'php', 'lua', 'osascript', 'expect', 'tclsh', 'gdb', 'lldb', 'sqlite3', 'psql', 'mysql', 'tmux', 'screen', 'irb', 'pry', 'Rscript', 'rscript', 'julia',
])

const escaped = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The text that starts at each place where a code string names a guarded program as a word (`system("PROGRAM runtime")`, `!PROGRAM runtime`, `send-keys 'PROGRAM runtime'`),
 * from the start of its path to the first character that closes a string or a statement.
 */
export function guardedWordsIn(spelled: string, guarded: ReadonlySet<string>): readonly string[] {
  // A name is looked for as the disk compares names: the words found are the program that runs when the text is run, whatever the spelling.
  const text = onDisk(spelled)
  const names = [...guarded].sort((first, second) => second.length - first.length).map(escaped)
  if (names.length === 0) return []
  const pattern = new RegExp(`(?<![\\w.-])(?:${names.join('|')})(?![\\w-]|\\.\\w)`, 'g')
  const found: string[] = []
  for (const match of text.matchAll(pattern)) {
    const before = text.slice(0, match.index)
    const start = before.length - (before.match(/[\w./~-]*$/)?.[0].length ?? 0)
    found.push(text.slice(start).split(/["'`)};|&\n<>]/)[0] as string)
  }
  return found
}

/** The command an alias of `gh` stands for, when it is a shell command (`gh alias set name '!line'`, or `--shell name line`). */
function ghAliasLines(arguments_: readonly string[]): readonly string[] {
  if (arguments_[0] !== 'alias' || arguments_[1] !== 'set') return []
  const words = arguments_.slice(2)
  const isShell = words.some((word) => word === '-s' || word === '--shell')
  const plain = words.filter((word) => !word.startsWith('-'))
  const expansion = plain.slice(1).join(' ')
  if (expansion === '') return []
  return expansion.startsWith('!') ? [expansion.slice(1)] : isShell ? [expansion] : []
}

/** The command `ssh` runs on the other side: the words after the host, once the options and their values are taken off. */
function remoteCommand(arguments_: readonly string[]): string | null {
  let index = 0
  while (index < arguments_.length && (arguments_[index] as string).startsWith('-')) index += SSH_VALUED.has(arguments_[index] as string) ? 2 : 1
  return index + 1 < arguments_.length ? arguments_.slice(index + 1).join(' ') : null
}

/** An option of `ssh` that takes no value, alone or several in one word. */
const SSH_FLAGS = /^-[46AaCfGgKkMNnqsTtVvXxYy]+$/

/** What the shell may make more words of, or another text: a variable, a substitution, braces, a pattern. */
const MAY_BE_MORE_WORDS = /[${*?[^#]/

/**
 * Whether the command line `ssh` is given is surely the words after the host: every option in front of the host is one that is known, with its value in the next word or in the same one,
 * no word may be more words than one, which would move the host or put a sign of the shell in the command, and the command does not start as an option, which `ssh` would still take as its own.
 */
export function handsOverItsWords(arguments_: readonly string[]): boolean {
  let index = 0
  while (index < arguments_.length && (arguments_[index] as string).startsWith('-')) {
    const word = arguments_[index] as string
    if (SSH_VALUED.has(word)) index += 2
    else if (SSH_FLAGS.test(word) || SSH_VALUED.has(word.slice(0, 2))) index += 1
    else return false
  }
  const command = arguments_[index + 1]
  return command !== undefined && !command.startsWith('-') && !arguments_.some((word) => MAY_BE_MORE_WORDS.test(word))
}

/** A value of an option, as a command line: the `exec=` of a checkpoint action taken off. */
function lineOf(value: string): string {
  const action = value.match(/^exec=(.*)$/s)
  return action === null ? value : (action[1] as string)
}

/** The command lines among the `-o` settings of `ssh` (and `scp`, `sftp`): `ProxyCommand`, `LocalCommand`, `KnownHostsCommand`, `RemoteCommand`. */
function settingLines(arguments_: readonly string[]): readonly string[] {
  return optionValues(arguments_, ['-o']).flatMap((value) => {
    const setting = value.match(SSH_COMMAND_SETTING)
    return setting === null ? [] : [setting[2] as string]
  })
}

/** The command lines that a program's options and words hand on, for the caller to read as shell. Empty when there are none. */
export function optionCommandLines(name: string, arguments_: readonly string[], guarded: ReadonlySet<string>): readonly string[] {
  const program = toolOf(name)
  const options = LINE_OPTIONS.get(program)
  const fromOptions = options === undefined ? [] : optionValues(arguments_, options).map(lineOf)
  const fromSettings = SETTING_PROGRAMS.has(program) ? settingLines(arguments_) : []
  const fromRemote = program === 'ssh' ? [remoteCommand(arguments_)].filter((line): line is string => line !== null) : []
  const fromAssignments = program === 'make' ? arguments_.filter((word) => word.startsWith('SHELL=')).flatMap((word) => guardedWordsIn(word.slice('SHELL='.length), guarded)) : []
  const fromLists = program === 'az' ? linesOfList(arguments_, '--scripts') : program === 'heroku' && arguments_[0]?.startsWith('run') === true ? [arguments_.slice(1).join(' ')] : []
  const fromAlias = program === 'gh' ? ghAliasLines(arguments_) : []
  const fromCode = CODE_PROGRAMS.has(program) ? arguments_.flatMap((word) => guardedWordsIn(word, guarded)) : []
  return [...fromOptions, ...fromSettings, ...fromRemote, ...fromAssignments, ...fromLists, ...fromAlias, ...fromCode, ...handedPathLines(name, arguments_), ...parameterLines(name, arguments_)]
}
