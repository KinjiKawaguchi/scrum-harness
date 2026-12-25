import type { SimpleCommand } from './shell-words.ts'
import { checkTime } from './judging-time.ts'
import { TEXT_TOOLS } from './program-kinds.ts'
import { toolOf } from './tool-names.ts'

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
  if (wrapper !== 'sudo') return false
  // `--login` is an option of its own, which takes no value, and not `--login-class` cut short.
  return SUDO_LETTERS_VALUED.test(option) || (option.length > 2 && option !== '--login' && SUDO_LONG_VALUED.some((name) => name.startsWith(option)))
}

/** The option of `env` and of `sudo` for the folder to run in: the letter, alone or behind those that take no value, or the long name, perhaps cut short, with its value behind it in the same word or in the next one. */
const FOLDER_FORMS: readonly (readonly [string, RegExp])[] = [
  ['env', /^(?:-[0iv]*C|--c(?:h(?:d(?:ir?)?)?)?(?:=|$))(.+)?$/s],
  ['sudo', /^(?:-[ABbEeHiKklNnPSsVv]*D|--chd(?:ir?)?(?:=|$))(.+)?$/s],
]

/** For each word behind `env` or `sudo`, the folder that it gives as their option, or null. A word of the command behind them may be written like one: a folder too many only adds a place that the command is judged in. With `withLogins` also the folder of a login or of a new root. */
export function foldersGivenInFront(words: readonly string[], withLogins = true): readonly (string | null)[] {
  const logins = withLogins ? foldersOfLogins(words) : []
  const forms = FOLDER_FORMS.map(([program, form]) => ({ form, from: words.findIndex((word) => toolOf(word) === program) })).filter(({ from }) => from !== -1)
  return words.map((word, at) => {
    const found = forms.map(({ form, from }) => (at > from ? form.exec(word) : null)).find((match) => match !== null)
    return found === undefined ? (logins[at] ?? null) : (found[1] ?? words[at + 1] ?? null)
  })
}

/*
 * Programs that start their command in a folder that no option names: `sudo`, `su` and `runuser` start it, with a login, in the home of the user, and `chroot` in the root it is given. The word of each that tells
 * the folder is given with it: a folder too many only adds a place that the command is judged in.
 */
/** The home of a user the guard cannot tell from the words: the folder of the user who runs the line, which is the only home the harness guards. */
const HOME = '~'
/** The options of `chroot` that take the next word. */
export const CHROOT_VALUED: ReadonlySet<string> = new Set(['--userspec', '--groups', '-u', '--user', '-g', '--group', '-G'])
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

/** For each word, the folder that it gives for a command that starts in the home of a user or in a root, or null. */
export function foldersOfLogins(words: readonly string[]): readonly (string | null)[] {
  const folders: (string | null)[] = words.map(() => null)
  // What stands behind a later `su` stands behind the first as well.
  const user = words.findIndex((word) => ['su', 'runuser'].includes(toolOf(word)))
  // A program that only reads or names what it is given does not run a word of its own: `sudo` behind it is a name.
  const firstReader = words.findIndex((word) => readsNames(word, words))
  const isRun = (at: number): boolean => firstReader === -1 || at < firstReader
  words.forEach((word, from) => {
    checkTime()
    const name = toolOf(word)
    if (user !== -1 && isRun(user) && from > user && LOGS_IN.test(word)) folders[from] = HOME
    if (!isRun(from)) return
    if (name === 'sudo') for (const at of sudoLogins(words, from)) folders[at] = HOME
    else if (name === 'chroot') {
      const root = chrootRoot(words, from)
      if (root !== null) folders[root] = words[root] as string
    }
  })
  return folders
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
  return { ...command, words: words.map((word, at) => (isForScript(at) ? MULTI_CALL : isForScript(at - 1) ? programAt(at - 1) : isNaming(at) ? programAt(at) : word)) }
}
