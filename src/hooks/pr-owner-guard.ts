import { resolved } from './folder-paths.ts'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { commandOfCall } from '../command-tools.ts'
import type { Config } from '../config.ts'
import { ownerOf } from '../notices/gave-up.ts'
import { nameOf, onDisk } from './disk-names.ts'
import { isSubstituted, simpleCommands, type SimpleCommand } from './shell-words.ts'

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

type Verb = 'create' | 'edit'

/** One `gh pr create` or `gh pr edit`: its arguments, whether the shell hands them on as they are written, and whether a `cd` came before it. */
type PrCall = { readonly verb: Verb; readonly args: readonly string[]; readonly isAsWritten: boolean; readonly isMoved: boolean }

/** The `gh pr create` and `gh pr edit` among the simple commands of a command. */
function prCalls(commands: readonly SimpleCommand[]): readonly PrCall[] {
  let isMoved = false
  return commands.flatMap(({ words, filled, expanding }) => {
    if (words[0] === 'cd' || words[0] === 'pushd') isMoved = true
    const [program, noun, verb, ...args] = words
    const isAsWritten = (filled?.length ?? 0) === 0 && (expanding?.length ?? 0) === 0
    return nameOf(program ?? '') === 'gh' && noun === 'pr' && (verb === 'create' || verb === 'edit') ? [{ verb, args, isAsWritten, isMoved }] : []
  })
}

/**
 * Whether a call only asks for its help text, which makes and changes nothing. `--help` counts only where no word in front of it can take it as its value: at the start, behind a word
 * that is not an option, or behind an option that holds its value (with a `=`). So the rule keeps no list of the options of `gh`, and one that `gh` gets later changes nothing.
 * Behind `--` it is no option, a later `--help=false` takes it back, and a word the shell fills in may be any of these.
 */
function asksOnlyForHelp({ args, isAsWritten }: PrCall): boolean {
  const at = args.indexOf('--help')
  if (at === -1 || !isAsWritten || args.includes('--') || args.some((word) => word.startsWith('--help='))) return false
  const before = args[at - 1]
  return before === undefined || !before.startsWith('-') || before.includes('=')
}

const firstLineIs = (text: string, name: string): boolean => ownerOf(text) === name

const fix = (name: string): string =>
  `put the line "Owner of this change: ${name}" first in the body (--body "Owner of this change: ${name}\\n\\n<text>"), or in a file you write first with the file tool and pass with --body-file`

/**
 * Why a member's `gh pr create` or `gh pr edit` is refused, or null. Only a session that is a member of a team that has a `mergeNotice` section is held to it; an
 * edit that does not set the body is let through.
 */
export function prOwnerReason(input: Record<string, unknown>, config: Config, name: string | null): string | null {
  if (config.mergeNotice === undefined || name === null || !config.members.includes(name)) return null
  const command = commandOfCall(input)
  if (command === null || !onDisk(command).includes('gh')) return null
  const cwd = typeof input.cwd === 'string' ? input.cwd : null
  for (const call of prCalls(simpleCommands(command)).filter((one) => !asksOnlyForHelp(one))) {
    const body = bodyOf(call.args, command, cwd, call.isMoved)
    if (body === null && call.verb === 'edit') continue
    if (body === null) return `a pull request of ${name} must say who owns it, and this one has no body to say it in: ${fix(name)}`
    if (body.text === null) return `the body of this pull request cannot be read from the command, so it cannot be checked for its owner line: ${fix(name)}`
    if (!firstLineIs(body.text, name)) return `the body of this pull request must start with the line "Owner of this change: ${name}" so that the merge train's notice reaches ${name}: ${fix(name)}`
  }
  return null
}
