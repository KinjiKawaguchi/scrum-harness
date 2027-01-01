import { dirname } from 'node:path'
import type { SimpleCommand } from './shell-words.ts'
import { checkTime } from './judging-time.ts'
import { TEXT_TOOLS } from './program-kinds.ts'
import { bracesExpanded, MOST_WORDS } from './spelled-names.ts'
import { toolOf } from './tool-names.ts'
import { CHROOT_VALUED, WRAPPERS } from './wrapper-table.ts'

/**
 * The forms in which the words of a program in front of a command are written: an option whose next word is its value, which is therefore not the command, and the word that
 * tells a multi-call program which program to be.
 */

/** An option of `time` that takes the next word, with its flags written in front of it (`-ao file`) or its long name cut short. */
const TIME_VALUED = /^(?:-[ahlpqvV]*[of]|--(?:o(?:u(?:t(?:p(?:ut?)?)?)?)?|f(?:o(?:r(?:m(?:at?)?)?)?)?))$/
/** An option of `sudo` that takes the next word, behind the letters that take no value (`-nu alice`). */
const SUDO_LETTERS_VALUED = /^-[ABbEeHiKklNnPSsVv]*[acCDghpRrTtUu]$/
/** The long options of `sudo` that take the next word. */
const SUDO_LONG_VALUED: readonly string[] = ['--auth-type', '--chdir', '--chroot', '--close-from', '--command-timeout', '--group', '--host', '--login-class', '--other-user', '--prompt', '--role', '--type', '--user']

/** An option of `env` that takes the next word, behind the letters that take no value (`-iu NAME`). */
const ENV_LETTERS_VALUED = /^-[0iv]*[aCPSu]$/
/** The long options of `env` that take the next word. */
const ENV_LONG_VALUED: readonly string[] = ['--argv0', '--chdir', '--split-string', '--unset']

/** Whether an option of a program in front takes the next word by a form that the list of its options does not hold: letters written together, or a long name, perhaps cut short. */
export function takesNextByForm(wrapper: string, option: string): boolean {
  if (wrapper === 'time') return TIME_VALUED.test(option)
  if (wrapper === 'env') return ENV_LETTERS_VALUED.test(option) || (option.length > 2 && ENV_LONG_VALUED.some((name) => name.startsWith(option)))
  // Letters of `unshare` written together take the next word by the last one (`-rw dir`).
  if (wrapper === 'unshare') return /^-[A-Za-z]+[RwSG]$/.test(option)
  if (wrapper !== 'sudo') return false
  // `--login` is an option of its own, which takes no value, and not `--login-class` cut short.
  return SUDO_LETTERS_VALUED.test(option) || (option.length > 2 && option !== '--login' && SUDO_LONG_VALUED.some((name) => name.startsWith(option)))
}

/** The option of `env` and of `sudo` for the folder to run in: the letter, alone or behind those that take no value, or the long name, perhaps cut short, with its value behind it in the same word or in the next one. */
const FOLDER_FORMS: readonly (readonly [string, RegExp])[] = [
  ['env', /^(?:-[0iv]*C|--c(?:h(?:d(?:ir?)?)?)?(?:=|$))(.+)?$/s],
  ['sudo', /^(?:-[ABbEeHiKklNnPSsVv]*D|--chd(?:ir?)?(?:=|$))(.+)?$/s],
  // The folder of `nsenter` is given in the word of the option: its value is not a word of its own.
  ['nsenter', /^(?:-[A-Za-z]*[wr]|--(?:wd|root)=)(.+)$/s],
  ['unshare', /^(?:-[A-Za-z]*[wR]|--(?:wd|root)(?:=|$))(.+)?$/s],
  ['systemd-run', /^(?:--working-dir[a-z]*(?:=|$)|(?:--property=|-p)?(?:Working|Root)Directory=)(.+)?$/s],
  ['start-stop-daemon', /^(?:-[A-Zbmoqtv]*[dr]|--ch(?:d(?:ir?)?|r(?:o(?:ot?)?)?)(?:=|$))(.+)?$/s],
  ['npm', /^--prefix(?:=|$)(.+)?$/s],
  ['npx', /^--prefix(?:=|$)(.+)?$/s],
  ['composer', /^(?:-d|--working-dir(?:=|$))(.+)?$/s],
  // The folder is the word behind the name of the job (`cmake -E chdir dir command`).
  ['cmake', /^chdir$(.+)?/s],
]

/** The options of the programs that start a command in a folder of their own and take the next word, where only the words in front of the command are read for the folder. */
const OPTIONS_WITH_VALUE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['nsenter', new Set(['-t', '--target', '-S', '--setuid', '-G', '--setgid'])],
  ['unshare', new Set(['-R', '--root', '-w', '--wd', '-S', '--setuid', '-G', '--setgid', '--propagation', '--setgroups', '--map-user', '--map-group', '--map-users', '--map-groups'])],
])

/** The place of the first word behind a program's options, which is its command: a word that takes the next one passes it by. */
function endOfOptions(words: readonly string[], from: number, valued: ReadonlySet<string>): number {
  let at = from + 1
  // Letters written together take the next word by the last one (`-rw dir`).
  const takesNext = (word: string): boolean => valued.has(word) || (/^-[A-Za-z]{2,}$/.test(word) && valued.has(`-${word.slice(-1)}`))
  while (at < words.length && (words[at] as string).startsWith('-')) at += takesNext(words[at] as string) ? 2 : 1
  return Math.min(at, words.length)
}

/** For each word behind `env` or `sudo`, the folder that it gives as their option, or null. A word of the command behind them may be written like one: a folder too many only adds a place that the command is judged in. With `withLogins` also the folder of a login or of a new root. */
export function foldersGivenInFront(words: readonly string[], withLogins = true): readonly (string | null)[] {
  const logins = withLogins ? foldersOfLogins(words) : []
  const forms = FOLDER_FORMS.map(([program, form]) => {
    const from = words.findIndex((word) => toolOf(word) === program)
    const valued = OPTIONS_WITH_VALUE.get(program)
    return { form, from, end: valued === undefined ? words.length : endOfOptions(words, from, valued) }
  }).filter(({ from }) => from !== -1)
  return words.map((word, at) => {
    const found = forms.map(({ form, from, end }) => (at > from && at < end ? form.exec(word) : null)).find((match) => match !== null)
    return found === undefined ? (logins[at] ?? null) : (found[1] ?? words[at + 1] ?? null)
  })
}

/*
 * Programs that start their command in a folder that no option names: `sudo`, `su` and `runuser` start it, with a login, in the home of the user, and `chroot` in the root it is given. The word of each that tells
 * the folder is given with it: a folder too many only adds a place that the command is judged in.
 */
/** The home of a user the guard cannot tell from the words: the folder of the user who runs the line, which is the only home the harness guards. */
const HOME = '~'
/** The options of `sudo` that take the next word and that `takesNextByForm` does not know. */
const SUDO_VALUED = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '-r', '-t'])
/** The options of `su` and `runuser` that start a login: `-`, `-l` or `--login` (cut short), alone, behind other letters, or with the command stuck to them (`-lc'cmd'`). */
const LOGS_IN = /^(?:-|--l(?:o(?:g(?:i(?:n)?)?)?)?|-[A-Za-z]*l.*)$/s

/** The places, among the words behind `sudo`, of its options that ask for a login (`-i`, `--login`), up to the command. */
function sudoLogins(words: readonly string[], from: number): readonly number[] {
  const places: number[] = []
  // A setting of a variable may stand among the options.
  for (let at = from + 1; at < words.length && ((words[at] as string).startsWith('-') || /^[A-Za-z_]\w*=/.test(words[at] as string)); at += 1) {
    const word = words[at] as string
    if (word === '--') break
    if (/^--logi(?:n)?$/.test(word) || /^-[ABbEeHKkNnPSsVv]*i/.test(word)) places.push(at)
    if (SUDO_VALUED.has(word) || takesNextByForm('sudo', word)) at += 1
  }
  return places
}

/** The place of the option that names the user in whose home `pkexec` starts the command, or null. */
function userOfPkexec(words: readonly string[], from: number): number | null {
  const options = words.slice(from + 1, endOfOptions(words, from, new Set(['--user', '-u'])))
  const at = options.findIndex((word) => word === '--user' || word === '-u')
  return at === -1 || options.includes('--keep-cwd') ? null : from + 1 + at
}

/** The place of the word that `chroot` is given for the root: the first that is not an option. */
function chrootRoot(words: readonly string[], from: number): number | null {
  for (let at = from + 1; at < words.length; at += 1) {
    const word = words[at] as string
    if (CHROOT_VALUED.has(word)) at += 1
    else if (!word.startsWith('-')) return at
  }
  return null
}

/** Whether a word is a program that only reads text or names files (`grep`, `ls`, `tar`, `find` without a command to run): the words behind it are not run. */
function readsNames(word: string, words: readonly string[]): boolean {
  const name = toolOf(word)
  if (TEXT_TOOLS.has(name) || name === 'tar') return true
  return name === 'find' && !words.some((one) => ['-exec', '-execdir', '-ok', '-okdir'].includes(one))
}

/** The places of the words that are the value of an option of a program put in front of a command, or the setting of a variable: one that is named like a program is none. */
function placesOfValues(words: readonly string[]): ReadonlySet<number> {
  const places = new Set(words.flatMap((word, at) => (/^[A-Za-z_]\w*=/.test(word) ? [at] : [])))
  let at = 0
  while (at < words.length) {
    const wrapper = toolOf(words[at] as string)
    const valued = WRAPPERS.get(wrapper)
    at += 1
    while (valued !== undefined && (words[at] ?? '').startsWith('-')) {
      const takesNext = valued.has(words[at] as string) || takesNextByForm(wrapper, words[at] as string)
      if (takesNext) places.add(at + 1)
      at += takesNext ? 2 : 1
    }
  }
  return places
}

/** For each word, the folder that it gives for a command that starts in the home of a user or in a root, or null. */
export function foldersOfLogins(words: readonly string[]): readonly (string | null)[] {
  const folders: (string | null)[] = words.map(() => null)
  // What stands behind a later `su` stands behind the first as well.
  const user = words.findIndex((word) => ['su', 'runuser'].includes(toolOf(word)))
  // A program that only reads or names what it is given does not run a word of its own: `sudo` behind it is a name.
  const values = placesOfValues(words)
  const firstReader = words.findIndex((word, at) => !values.has(at) && readsNames(word, words))
  const isRun = (at: number): boolean => firstReader === -1 || at < firstReader
  words.forEach((word, from) => {
    checkTime()
    const name = toolOf(word)
    if (user !== -1 && isRun(user) && from > user && LOGS_IN.test(word)) folders[from] = HOME
    if (!isRun(from)) return
    if (name === 'sudo') for (const at of sudoLogins(words, from)) folders[at] = HOME
    const ofUser = name === 'pkexec' ? userOfPkexec(words, from) : null
    if (ofUser !== null) folders[ofUser] = HOME
    else if (name === 'chroot') {
      const root = chrootRoot(words, from)
      if (root !== null) folders[root] = words[root] as string
    }
  })
  return folders
}

/** The words of `find` behind its own options (`-H`, `-L`, `-P`, `-O1`, `-D debugoption`) and in front of its first test: the places it looks in. With none, it looks in the folder it stands in. */
function placesToLookIn(words: readonly string[]): readonly string[] {
  const rest = words.slice(words.findIndex((word) => toolOf(word) === 'find') + 1)
  const own = rest.findIndex((word, at) => !/^-(?:[HLP]|O\d?)$/.test(word) && !(word === '-D' || rest[at - 1] === '-D'))
  const behind = own === -1 ? [] : rest.slice(own)
  const end = behind.findIndex((word) => word.startsWith('-') || ['(', '!', ','].includes(word))
  const places = end === -1 ? behind : behind.slice(0, end)
  // A place that a variable leaves empty is no word.
  const written = places.filter((place) => place !== '')
  return written.length === 0 ? ['.'] : written
}

/**
 * A place that `find` looks in, and the folder above it, for each word that braces make. Above a pattern it is told by the text in front of the last name, as `find` tells it: a `..` behind
 * a pattern leads up from a folder that is not known. Braces that make more words than are read stay as they are. A variable in braces is written without them, and above any other expansion
 * in braces no folder is told.
 */
function withAbove(place: string): readonly string[] {
  const plain = place.replace(/\$\{([A-Za-z_]\w*)\}(?!\w)/g, (_whole, name: string) => `$${name}`)
  const made = bracesExpanded(plain)
  const places = made.length < MOST_WORDS ? made : [plain]
  const above = (one: string): readonly string[] => (/[*?[(^#]/.test(one) ? [dirname(one)] : one.includes('${') ? [] : [`${one.replace(/(?<!\/)\/+$/, '')}/..`])
  return [...new Set([...places, ...places.flatMap(above)])]
}

/**
 * The folders in which `find` starts the commands of `-execdir` and `-okdir`: the folder of each file it finds, which for the files in the places it looks in, and for those just below them,
 * is the place itself or the folder above it. A place that a command gives (`$()` in the words) or an argument (`$1`) adds none: the command is judged where the line stands.
 */
export function foldersOfFound(words: readonly string[]): readonly string[] {
  const isFinding = words.some((word) => toolOf(word) === 'find')
  if (!isFinding || !words.some((word) => word === '-execdir' || word === '-okdir')) return []
  return placesToLookIn(words).filter((place) => !/\$(?:\(\)|\{?[\d@*])/.test(place)).flatMap(withAbove)
}

/** The long name of the option of `env` that holds a command line, whole or cut short, with the line behind it in the same word or in the next one. */
export const SPLITS_LONG = /^--s(?:p(?:l(?:i(?:t(?:-(?:s(?:t(?:r(?:i(?:ng?)?)?)?)?)?)?)?)?)?)?(?:=|$)/

/** The option that tells the multi-call program of the core tools which of them to be. */
const NAMES_PROGRAM = /^--coreutils-prog(?:-shebang)?=/
/** The form of it for the first line of a script. The word behind it is the name of the script, which the program does not get: what comes next is its first word. */
const NAMES_FOR_SCRIPT = /^--coreutils-prog-shebang=/
const MULTI_CALL = 'coreutils'

/**
 * The command with the program that a multi-call program is told to be in the place of the word that tells it (`coreutils --coreutils-prog=rm file`), so that it is read as that program. Behind
 * the form for a script the program stands in the place of the script's name, and every word keeps its place: the command says by their places which words the shell fills in.
 */
export function asNamedProgram(command: SimpleCommand): SimpleCommand {
  const { words } = command
  const isNaming = (at: number): boolean => at > 0 && NAMES_PROGRAM.test(words[at] as string) && toolOf(words[at - 1] as string) === MULTI_CALL
  const isForScript = (at: number): boolean => isNaming(at) && NAMES_FOR_SCRIPT.test(words[at] as string) && at + 1 < words.length
  const programAt = (at: number): string => (words[at] as string).replace(NAMES_PROGRAM, '')
  const named = words.map((word, at) => (isForScript(at) ? MULTI_CALL : isForScript(at - 1) ? programAt(at - 1) : isNaming(at) ? programAt(at) : word))
  // The same list where no name changes: what the reader knows of its words is kept by it.
  return named.every((word, at) => word === words[at]) ? command : { ...command, words: named }
}
