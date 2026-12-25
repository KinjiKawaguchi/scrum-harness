/**
 * How the guard's rules find a call of `gh` in a command and read the names in its words, so that each rule holds a call under every name `gh` takes, wherever its options
 * stand.
 */

import { effective, mayStandInFront } from './command-reach.ts'
import { nameOf } from './disk-names.ts'
import type { SimpleCommand } from './shell-words.ts'

/**
 * The words of a command from `gh` on, or null when it does not run `gh`. What stands in front of the program (an assignment, a keyword, a program that runs it) is taken off, and
 * so is a modifier of zsh (`noglob`, `repeat 2`) or a word that may turn out empty.
 */
export function ghWords(command: SimpleCommand): readonly string[] | null {
  // A word of a command that runs none of its words is not run.
  if (command.isOnlyNamed === true) return null
  const words = effective(command.words)
  const behind = effective(words.slice(words.findIndex((word) => !mayStandInFront(word))))
  return nameOf(behind[0] ?? '') === 'gh' ? behind : null
}

/**
 * The place of the next word from `from` that `gh` reads as the name of a command, or -1. As `gh` looks for it: an option is passed over, and with it the next word where the option
 * holds no value of its own (`-R o/r`, `--repo o/r`; not `-Ro/r`, `--repo=o/r` or `--help`), whether or not `gh` knows the option. Behind `--` no word names a command.
 */
function nameAt(words: readonly string[], from: number): number {
  for (let at = from; at < words.length; at += 1) {
    const word = words[at] as string
    if (word === '--') return -1
    if (word !== '' && !word.startsWith('-')) return at
    if (!word.includes('=') && word !== '--help' && (word.startsWith('--') || word.length === 2)) at += 1
  }
  return -1
}

/**
 * Whether the shell hands the words of a call on as they are written: none from the program on is expanded, and none holds a `$`, which every word the shell fills a value into keeps,
 * also in a command found behind another.
 */
function isAsWritten({ expanding, words }: SimpleCommand, call: readonly string[]): boolean {
  const from = words.length - call.length
  return !(expanding ?? []).some((at) => at >= from) && !call.some((word) => word.includes('$'))
}

/**
 * Whether a call only asks for its help text, which makes and changes nothing; `words` are those of `gh` and `args` those left without the names. `--help` counts only where no word
 * in front of it can take it as its value: at the start, behind a word that is not an option, or behind an option that holds its value (with a `=`). So the rule keeps no list of the
 * options of `gh`, and one that `gh` gets later changes nothing. Behind `--` it is no option, a later `--help=false` takes it back, and a word the shell fills in may be any of these.
 */
export function asksOnlyForHelp(command: SimpleCommand, words: readonly string[], args: readonly string[]): boolean {
  const at = args.indexOf('--help')
  if (at === -1 || !isAsWritten(command, words) || args.includes('--') || args.some((word) => word.startsWith('--help='))) return false
  const before = args[at - 1]
  return before === undefined || !before.startsWith('-') || before.includes('=')
}

/** The words of a call of `gh api` but the program and the name, or null when the words of `gh` are no such call. */
export function apiArgs(words: readonly string[]): readonly string[] | null {
  const named = nameAt(words, 1)
  return named !== -1 && words[named] === 'api' ? words.filter((_, at) => at !== 0 && at !== named) : null
}

/** What a call of `gh pr` does to a pull request. */
export type PrVerb = 'create' | 'edit'

/** What the words behind `gh pr` do: the names that make a pull request (`new` is another name of `create`, and `revert` makes one that takes a change back), and the one that changes one. */
const PR_VERBS = new Map<string, PrVerb>([['create', 'create'], ['new', 'create'], ['revert', 'create'], ['edit', 'edit']])

/** Every name `prCall` takes behind `gh pr`. */
export const PR_VERB_NAMES: readonly string[] = [...PR_VERBS.keys()]

/** A call that makes or changes a pull request: the name it was given under, what that does, and every word but the program and the two names. */
export type GhPrCall = { readonly name: string; readonly verb: PrVerb; readonly args: readonly string[] }

/** The call that makes or changes a pull request in the words of `gh`, or null. Every word but the program and the two names is an argument, since `gh` takes the options of a command in front of its name too. */
export function prCall(words: readonly string[]): GhPrCall | null {
  const noun = nameAt(words, 1)
  if (noun === -1 || words[noun] !== 'pr') return null
  const named = nameAt(words, noun + 1)
  const name = named === -1 ? '' : (words[named] as string)
  const verb = PR_VERBS.get(name)
  return verb === undefined ? null : { name, verb, args: words.filter((_, at) => at !== 0 && at !== noun && at !== named) }
}
