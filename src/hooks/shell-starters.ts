import { fedAt } from './fed-input.ts'
import { commandStrings, scriptWords } from './script-words.ts'
import { toolOf } from './tool-names.ts'
import type { SimpleCommand } from './shell-words.ts'

/**
 * Programs that start a shell when they are given no command to run. The shell reads its commands from the input of the program, so a line that feeds such a program text
 * runs that text as commands, as a line that feeds a shell does.
 */

type Options = { readonly letters: ReadonlySet<string>; readonly plain: readonly string[]; readonly at: readonly number[] }

/**
 * The options of a command and its other words. A short option is one letter, and letters stand together (`-vp`); a letter in `valued` takes the rest of its word, or else the next word, as its
 * value. A long option is kept with its name (`--shell`), without a value that is joined to it. A minus sign alone is a word, and `--` ends the options.
 */
function optionsOf(arguments_: readonly string[], valued: string): Options {
  const letters = new Set<string>()
  const plain: string[] = []
  const at: number[] = []
  for (let index = 0; index < arguments_.length; index += 1) {
    const word = arguments_[index] as string
    if (word === '--') {
      plain.push(...arguments_.slice(index + 1))
      at.push(...arguments_.slice(index + 1).map((_, offset) => index + 1 + offset))
      break
    }
    if (!word.startsWith('-') || word === '-') {
      plain.push(word)
      at.push(index)
    } else if (word.startsWith('--')) letters.add(word.replace(/=.*$/s, ''))
    else {
      const used = [...word.slice(1)].findIndex((letter) => valued.includes(letter))
      for (const letter of used === -1 ? word.slice(1) : word.slice(1, used + 2)) letters.add(letter)
      if (used !== -1 && used === word.length - 2) index += 1
    }
  }
  return { letters, plain, at }
}

const hasAny = (found: Options, names: readonly string[]): boolean => names.some((name) => found.letters.has(name))
/** The options that ask a program for its version or help, and so start nothing. */
const ASKS_FOR_HELP = ['--help', '--version', '-V']

/** Programs that stand in front of another program and are then given none: they start a shell. */
export const STARTS_WHERE_ALONE = new Set(['chroot', 'unshare', 'nsenter', 'pkexec'])
/** Programs that are like `ssh` in what they do with no command. */
export const SSH_LIKE = new Set(['ssh', 'slogin', 'rsh', 'mosh', 'autossh'])
/** Programs that put another program in front of one, and the letters of their options that take a value. */
export const IN_FRONT: ReadonlyMap<string, string> = new Map([['sshpass', 'pfdP'], ['caffeinate', 'tw'], ['arch', ''], ['strace', 'eEopsSuPOabIxXR'], ['fakeroot', 'lisb']])
/** The subcommands of `tmux` that start a shell when they are given no command. */
const TMUX_STARTS = new Set(['new', 'new-session', 'new-window', 'neww', 'split-window', 'splitw', 'respawn-pane', 'respawnp', 'respawn-window', 'respawnw'])
/** The words that name the input of a shell instead of a file to run. */
const NAMES_THE_INPUT = new Set(['-', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0'])

/** Whether a name is spelled by a parameter or a substitution, in part or whole, so which program it is does not stand in the line. */
const isNamedByVariable = (name: string): boolean => /[$`]/.test(name)

/** The last part of the path that a command word spells, without its quotes. */
const nameWord = (word: string): string => word.replace(/^["']|["']$/g, '').split('/').at(-1) as string

/** A program that a parameter names, and is given no file to run: it may be a shell that reads its input. */
function isShellByVariable(arguments_: readonly string[]): boolean {
  if (arguments_.some((word) => ASKS_FOR_HELP.includes(word))) return false
  const found = optionsOf(arguments_.map((word) => word.replace(/^\+/, '-')), 'oOc')
  return found.letters.has('s') || (!found.letters.has('c') && found.plain.every((word) => NAMES_THE_INPUT.has(word)))
}

/** Whether `sudo` or `doas` is asked for a shell, with `-s` or `-i`, and has no command behind its options. */
function isShellOfSudo(words: readonly string[]): boolean {
  const at = words.findIndex((word) => ['sudo', 'doas'].includes(toolOf(word)))
  const found = optionsOf(words.slice(at + 1), 'ughpCDRTUrt')
  return found.plain.length === 0 && hasAny(found, ['s', 'i', '--shell', '--login'])
}

/** The programs named by their own word, with the words that follow them. */
function startsByName(name: string, arguments_: readonly string[]): boolean {
  if (arguments_.some((word) => ASKS_FOR_HELP.includes(word))) return false
  if (name === 'script') return commandStrings(arguments_).length === 0 && scriptWords(arguments_).commands.length === 0
  if (SSH_LIKE.has(name)) {
    const found = optionsOf(arguments_, 'BbcDEeFIiJLlMmOopQRSWw')
    return found.plain.length <= 1 && !hasAny(found, ['V', 'Q', 'G', 'O', 'N', 'W'])
  }
  if (name === 'su') return commandStrings(arguments_).length === 0
  if (name === 'runuser') return !hasAny(optionsOf(arguments_, 'cugGsw'), ['c', 'u', '--command', '--user'])
  if (name === 'at' || name === 'batch') return !hasAny(optionsOf(arguments_, 'qmtf'), ['f', 'l', 'r', 'd', 'c', 'V', '-f'])
  if (name === 'sg' || name === 'newgrp') return optionsOf(arguments_, 'c').plain.filter((word) => word !== '-').length <= 1 && commandStrings(arguments_).length === 0
  if (name === 'login') return optionsOf(arguments_, 'hrp').plain.filter((word) => word !== '-').length <= 1 && !arguments_.some((word) => /^-[A-Za-z]*f/.test(word))
  if (name === 'crontab') {
    const found = optionsOf(arguments_, 'u')
    return !hasAny(found, ['l', 'r', 'e', 'i']) && (found.plain.length === 0 || found.plain[0] === '-')
  }
  // Behind a program that stands in front of it (`strace pkexec`) it is no wrapper that was taken off.
  if (name === 'pkexec') return optionsOf(arguments_, 'u').plain.length === 0
  if (name === 'poetry' || name === 'pipenv') return arguments_[0] === 'shell'
  if (name === 'nix-shell') return !arguments_.some((word) => word === '--run' || word === '--command')
  return false
}

/** `tmux` and `screen`, which start a shell where they are not given a command. */
function startsMultiplexer(name: string, arguments_: readonly string[]): boolean {
  if (name === 'screen') {
    const found = optionsOf(arguments_, 'cehpSTtxXQs')
    return found.plain.length === 0 && (found.letters.has('m') || !hasAny(found, ['l', 'r', 'R', 'x', 'd', 'D', 'X', 'Q', 'v', 'w']))
  }
  const top = optionsOf(arguments_, 'cfLST')
  if (hasAny(top, ['V'])) return false
  const sub = top.plain[0]
  if (sub === undefined) return true
  return TMUX_STARTS.has(sub) && optionsOf(arguments_.slice((top.at[0] as number) + 1), 'cenEFnPsTtxy').plain.length === 0
}

/**
 * Whether a command is a program that starts a shell and has no command to run: its words, what is left of them when the wrappers (`sudo`, `env`, `nohup`) are taken off, and the wrappers.
 * A shell itself is not one: the reader of command words knows the shells. A program that a parameter names is, unless the part of its path that stands in the line is no shell's.
 */
export function startsShellOnInput(words: readonly string[], rest: readonly string[], wrappers: ReadonlySet<string>): boolean {
  const [first, ...arguments_] = rest
  // The options of `sudo` that stand together (`-iu alice`) are not all known to the reader of its words, so what it takes for the command may be the value of one of them.
  if ((wrappers.has('sudo') || wrappers.has('doas')) && isShellOfSudo(words)) return true
  if (first === undefined) return [...wrappers].some((wrapper) => STARTS_WHERE_ALONE.has(wrapper)) && !words.some((word) => ASKS_FOR_HELP.includes(word))
  const last = nameWord(first)
  if (isNamedByVariable(last)) return isShellByVariable(arguments_)
  const name = toolOf(last)
  const prefix = IN_FRONT.get(name)
  if (prefix !== undefined) {
    const inner = arguments_.slice((optionsOf(arguments_, prefix).at[0] ?? arguments_.length))
    return inner.length === 0 ? name === 'fakeroot' : startsShellOnInput(words, inner, wrappers)
  }
  return name === 'tmux' || name === 'screen' ? startsMultiplexer(name, arguments_) : startsByName(name, arguments_)
}

/** A parameter that holds the user's shell, or the one that runs. */
const HOLDS_A_SHELL = /^\$(?:SHELL|BASH|0|\{(?:SHELL|BASH|0)\})$/

/**
 * Whether the command at a place is a program that starts a shell and is given text on its input. One that a parameter names may be any program (`run() { "$@"; }`), so it is one only where
 * it is given the text where it stands. A word that the reader takes for a command in case it names one (a path that a command is given) is no program that the line runs.
 */
export function startsShellOnFedInput(commands: readonly SimpleCommand[], at: number, rest: readonly string[], wrappers: ReadonlySet<string>): boolean {
  const command = commands[at] as SimpleCommand
  if (command.isOnlyNamed === true || !startsShellOnInput(command.words, rest, wrappers)) return false
  const name = nameWord(rest[0] ?? '')
  const { inPlace, atAll } = fedAt(commands, at)
  return isNamedByVariable(name) && !HOLDS_A_SHELL.test(name) ? inPlace : atAll
}
