import type { SimpleCommand } from './shell-words.ts'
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

/** For each word behind `env` or `sudo`, the folder that it gives as their option, or null. A word of the command behind them may be written like one: a folder too many only adds a place that the command is judged in. */
export function foldersGivenInFront(words: readonly string[]): readonly (string | null)[] {
  const forms = FOLDER_FORMS.map(([program, form]) => ({ form, from: words.findIndex((word) => toolOf(word) === program) })).filter(({ from }) => from !== -1)
  return words.map((word, at) => {
    const found = forms.map(({ form, from }) => (at > from ? form.exec(word) : null)).find((match) => match !== null)
    return found === undefined ? null : (found[1] ?? words[at + 1] ?? null)
  })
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
