import { resolved } from './folder-paths.ts'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { commandOfCall } from '../command-tools.ts'
import type { Config } from '../config.ts'
import { ownerOf } from '../notices/gave-up.ts'
import { allCommands, effective } from './command-reach.ts'
import { asksOnlyForHelp, ghWords, PR_VERB_NAMES, prCall, type GhPrCall } from './gh-calls.ts'
import { withInputGiven } from './given-by-input.ts'
import { inEitherReading } from './shell-escapes.ts'
import { isSubstituted, type SimpleCommand } from './shell-words.ts'

/**
 * The rule that a member's pull request names its owner on the first line of the body (`Owner of this change: <name>`), so that the merge train's notice reaches
 * that member and not the lead. A deterrent like the self guard: `gh api`, a script or the web page reach the body without it. The body is read without running
 * anything: a word, one `$(cat <<'EOF' ... EOF)`, or a file named by `--body-file`; a body that cannot be read from the command is refused with the same fix.
 */

/** What the body of a command is: its text, null when it cannot be read from the command, or absent when the command sets none. */
type Body = { readonly text: string | null } | null

const BODY_FLAGS = new Set(['--body', '-b'])
const FILE_FLAGS = new Set(['--body-file', '-F'])
const MAX_FILE_BYTES = 1_000_000
/** `$(cat <<'EOF' ... EOF)`, the form an agent writes a body in. */
const CAT_HEREDOC = /\$\(\s*cat\s+<<-?\s*(['"]?)(\w+)\1[ \t]*\n([\s\S]*?)\n[ \t]*\2[ \t]*\n?\s*\)/g

/** What stands around a word in the JSON a hook is given: anything that is no part of a name, where a line break or a tab is written as two characters. */
const APART = String.raw`(\\[nrt]|[^A-Za-z0-9_-])`
const inOrder = ([first, second, third]: readonly string[]): string => {
  const between = `(${APART}|${APART}.*${APART})`
  return `${APART}${first}${between}${second}${between}${third}[^A-Za-z0-9_-]`
}

/**
 * The lines this rule may judge, as a pattern for `grep -E` on the JSON a hook is given: `bin/scrum` starts node for them in a team that has the rule. It looks for the three words
 * in any order and any place, so that node, which reads the line as it is meant, decides what they are. A file system that takes a name in any case runs `GH` too.
 */
export const OWNER_RULE_LINES: string = (() => {
  const [gh, pr, verb] = ['[Gg][Hh]', 'pr', `(${PR_VERB_NAMES.join('|')})`]
  return [[gh, pr, verb], [gh, verb, pr], [pr, gh, verb], [pr, verb, gh], [verb, gh, pr], [verb, pr, gh]].map(inOrder).join('|')
})()

/** The value of a flag of `gh pr`, in the forms `--flag value`, `--flag=value`, and for a short flag `-fvalue`. The last one wins, as in `gh`. */
function flagValue(args: readonly string[], long: ReadonlySet<string>): string | null | undefined {
  let found: string | null | undefined
  args.forEach((word, index) => {
    const [name = '', ...rest] = word.split('=')
    if (long.has(word)) found = args[index + 1] ?? null
    else if (word.startsWith('--') && long.has(name) && rest.length > 0) found = rest.join('=')
    else if (!word.startsWith('--') && word.length > 2 && long.has(word.slice(0, 2))) found = word.slice(2).replace(/^=/, '')
  })
  return found
}

function fileText(path: string, cwd: string | null, isMoved: boolean): string | null {
  if (path === '-' || isSubstituted(path)) return null
  const expanded = path.startsWith('~/') ? `${homedir()}${path.slice(1)}` : path
  if (!isAbsolute(expanded) && (isMoved || cwd === null)) return null
  const target = resolved(cwd ?? '/', expanded)
  try {
    return statSync(target).size > MAX_FILE_BYTES ? null : readFileSync(target, 'utf8')
  } catch {
    return null
  }
}

/** The text of the one here-document of a command, when the command has just that one, in a `$(cat <<EOF ...)`. */
function heredocText(command: string): string | null {
  const found = [...command.matchAll(CAT_HEREDOC)]
  return found.length === 1 ? (found[0]?.[3] ?? null) : null
}

function bodyOf(args: readonly string[], command: string, cwd: string | null, isMoved: boolean): Body {
  const literal = flagValue(args, BODY_FLAGS)
  const file = flagValue(args, FILE_FLAGS)
  if (literal === undefined && file === undefined) return null
  if (file !== undefined && file !== null && literal === undefined) return { text: fileText(file, cwd, isMoved) }
  if (literal === undefined || literal === null) return { text: null }
  return { text: literal === '$()' ? heredocText(command) : isSubstituted(literal) ? null : literal }
}

/** One call that makes or changes a pull request, with whether a `cd` came before it. */
type PrCall = GhPrCall & { readonly isMoved: boolean }

/**
 * The calls that make or change a pull request among the commands a line runs, without those that only ask for help. The commands are those the other guards judge: what stands in
 * front of a command is taken off, and a text that is handed on to a shell is read too.
 */
function prCalls(commands: readonly SimpleCommand[]): readonly PrCall[] {
  let isMoved = false
  return commands.flatMap((command) => {
    // A word of a command that runs none of its words is not run.
    if (command.isOnlyNamed === true) return []
    const [program] = effective(command.words)
    if (program === 'cd' || program === 'pushd') isMoved = true
    const words = ghWords(command)
    const call = words === null ? null : prCall(words)
    return words === null || call === null || asksOnlyForHelp(command, words, call.args) ? [] : [{ ...call, isMoved }]
  })
}

const firstLineIs = (text: string, name: string): boolean => ownerOf(text) === name

const fix = (name: string): string =>
  `put the line "Owner of this change: ${name}" first in the body (--body "Owner of this change: ${name}\\n\\n<text>"), or in a file you write first with the file tool and pass with --body-file`

/**
 * Why a member's call that makes or changes a pull request (`gh pr create`, `new`, `revert`, `edit`) is refused, or null. Only a session that is a member of a team that has a `mergeNotice` section is held to it; an
 * edit that does not set the body is let through.
 */
export function prOwnerReason(input: Record<string, unknown>, config: Config, name: string | null): string | null {
  if (config.mergeNotice === undefined || name === null || !config.members.includes(name)) return null
  const command = commandOfCall(input)
  if (command === null) return null
  const cwd = typeof input.cwd === 'string' ? input.cwd : null
  return inEitherReading(() => reasonAmong(prCalls(withInputGiven(allCommands(command))), command, cwd, name), (reason) => reason !== null)
}

/** Why one of the calls is refused to the member `name`, or null. */
function reasonAmong(calls: readonly PrCall[], command: string, cwd: string | null, name: string): string | null {
  for (const call of calls) {
    const body = bodyOf(call.args, command, cwd, call.isMoved)
    if (body === null && call.verb === 'edit') continue
    if (body === null) return `a pull request of ${name} must say who owns it, and this one has no body to say it in: ${fix(name)}`
    if (body.text === null) return `the body of this pull request cannot be read from the command, so it cannot be checked for its owner line: ${fix(name)}`
    if (!firstLineIs(body.text, name)) return `the body of this pull request must start with the line "Owner of this change: ${name}" so that the merge train's notice reaches ${name}: ${fix(name)}`
  }
  return null
}
