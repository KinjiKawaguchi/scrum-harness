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
export const STARTS_WHERE_ALONE = new Set(['chroot', 'unshare', 'nsenter'])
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
  if (name === 'pkexec') return optionsOf(arguments_, 'u').plain.length === 0
  if (name === 'crontab') {
    const found = optionsOf(arguments_, 'u')
    return !hasAny(found, ['l', 'r', 'e', 'i']) && (found.plain.length === 0 || found.plain[0] === '-')
  }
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

/** The commands that open a group, and the words of those that close one. */
const OPENS = new Set(['{', 'if', 'while', 'until', 'for', 'select', 'case'])
const CLOSES = new Set(['}', 'fi', 'done', 'esac'])
const hasInput = (command: SimpleCommand): boolean => command.heredocs !== undefined || (command.inputs ?? []).some((input) => input !== '/dev/null')

/** The groups that hold the command at a place, as the places of the command that opens each and of the one that closes it: a redirection on the closing command is the input of the group. */
function groupsAround(commands: readonly SimpleCommand[], at: number): readonly { readonly open: number; readonly close: number }[] {
  const opened: number[] = []
  const around: { open: number; close: number }[] = []
  commands.forEach((command, index) => {
    const word = command.words[0] ?? ''
    if (OPENS.has(word)) opened.push(index)
    else if (CLOSES.has(word)) {
      const open = opened.pop()
      if (open !== undefined && open <= at && at <= index) around.push({ open, close: index })
    }
  })
  return around
}

/** Whether a pipe stands in front of the command at a place, or of a subshell around it. Behind a subshell the pipe is that of its last command. What a substitution in its own words runs stands between the two and is passed over. */
function isBehindPipe(commands: readonly SimpleCommand[], at: number): boolean {
  const scope = commands[at]?.scope ?? []
  return [...scope, ''].some((_, depth) => {
    const around = scope.slice(0, depth)
    const isInside = (one: SimpleCommand): boolean => around.every((name, level) => one.scope?.[level] === name)
    const from = depth === scope.length ? at : commands.findIndex((one) => isInside(one) && one.scope?.[depth] === scope[depth])
    return commands.slice(0, from).findLast((one) => isInside(one) && (one.scope?.[depth] ?? 'g').endsWith('g'))?.isPiped === true
  })
}

/** Whether a subshell around the command at a place has a redirection of its input: it stands behind the subshell, as a command without words. */
function isInFedSubshell(commands: readonly SimpleCommand[], at: number): boolean {
  return (commands[at]?.scope ?? []).some((name, depth) => {
    const behind = commands.slice(at + 1).find((one) => one.scope?.[depth] !== name)
    return behind !== undefined && behind.words.length === 0 && hasInput(behind)
  })
}

/** Whether the command at a place is given text on its input where the line says so of it: its own redirection, the pipe in front of it or of a group around it, or an `exec` that redirects the shell. */
function isFedByTheLine(commands: readonly SimpleCommand[], at: number): boolean {
  const command = commands[at] as SimpleCommand
  return hasInput(command) || command.words[0] === 'coproc' || isBehindPipe(commands, at) || isInFedSubshell(commands, at) || commands.slice(0, at).some((one) => one.words[0] === 'exec' && hasInput(one)) ||
    groupsAround(commands, at).some(({ open, close }) => commands[open - 1]?.isPiped === true || hasInput(commands[close] as SimpleCommand))
}

/**
 * Whether the command at a place is a program that starts a shell and may be given text on its input. A program that a parameter names is only one where the line says of it that it is fed: it may be any
 * program, and a redirection elsewhere in the line is not its input. For the others, the redirection of a command that has the program's name among its words counts (`bash -c su <<< …`), since the program stands in a string that the shell reads.
 */
export function startsShellOnFedInput(commands: readonly SimpleCommand[], at: number, rest: readonly string[], wrappers: ReadonlySet<string>): boolean {
  // A word that the reader takes for a command in case it names one (a path that a command is given) is no program that the line runs.
  if ((commands[at] as SimpleCommand).isOnlyNamed === true || !startsShellOnInput((commands[at] as SimpleCommand).words, rest, wrappers)) return false
  const name = nameWord(rest[0] ?? '')
  return isFedByTheLine(commands, at) || (!isNamedByVariable(name) && commands.some((one, index) => index !== at && hasInput(one) && one.words.some((word) => word.includes(name))))
}
