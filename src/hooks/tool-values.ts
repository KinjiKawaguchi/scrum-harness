import { homedir } from 'node:os'
import { effective } from './command-reach.ts'
import type { SimpleCommand } from './shell-words.ts'
import { shownByLine } from './shown-values.ts'

/** A variable in a text, plain or in braces; not one that zsh takes a part or another form of, by `[` or a modifier behind it. */
const NAMED = /\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})(?!\w|\[|:[A-Za-z&])/g
/** A value that reads the same wherever it is put: no quote, no operator, no expansion. */
const PLAIN = /^[\w\s./:,@%+=~-]*$/
/** What the session gives a variable that the line does not set; the folder of the command stands for its name. */
const OF_THE_SESSION: Readonly<Record<string, () => string | undefined>> = { HOME: () => homedir(), PWD: () => '.', TMPDIR: () => process.env.TMPDIR }
/** Commands that set variables which their words do not name. */
const SOURCES = new Set(['.', 'source'])

/** What may stand in front of the first assignment of a line: blank lines and comments. */
const BEFORE_THE_FIRST = /^(?:\s*#[^\n]*\n)*\s*/
/** What the shell of the line may run before its first assignment: a `cd` to a written folder, with what ends the shell where it fails, and `set` for its options. */
const AHEAD = /(?:(?:builtin[ \t]+)?cd[ \t]+(?:"[^"$`\\]*"|'[^']*'|[\w./:,@%+=~-]+)([ \t]*\|\|[ \t]*exit(?:[ \t]+\d+)?)?|(set)[ \t]+-[a-z]+(?:[ \t]+pipefail)?)[ \t]*(&&|[;\n])\s*/y
/** An assignment alone, of a plain or quoted text, that `&&`, a `;` or a new line ends. */
const ASSIGNED_ALONE = /(export[ \t]+)?([A-Za-z_]\w*)=(?:"[^"$`\\]*"|'[^']*'|[\w./:,@%+=~-]*)[ \t]*(&&|[;\n])\s*/y
/** A `&` that runs what stands in front of it apart from the shell of the line, which then has not what that assigns. */
const RUNS_APART = /(?<![&|<>])&(?![&>])/
/** What ends a chain of `&&`: what stands behind it may run where a command of the chain was skipped. */
const BREAKS_CHAIN = /;|\n|\|\|/

/** `env`, which may run a program without what the session gives. */
const NAMES_ENV = /(?<![\w$])env(?![\w=])/

/** Whether a text names a variable only where it uses it; with `isSet`, where it gives it a text with `=` too. */
const isOnlyUsed = (name: string, text: string, isSet: boolean): boolean => !new RegExp(`(?<![\\w$]|\\$\\{)${name}(?!\\w)${isSet ? '(?!=(?!=))' : ''}`).test(text)

/**
 * Where the first assignment of a line may stand: behind its comments, and behind what `AHEAD` reads where nothing is run apart. And whether it may be skipped:
 * it stands in a chain of `&&` behind a `cd` that can fail.
 */
function assignmentsStart(source: string): { readonly start: number; readonly isSkippable: boolean } {
  let start = BEFORE_THE_FIRST.exec(source)?.[0].length ?? 0
  let isSkippable = false
  if (RUNS_APART.test(source)) return { start, isSkippable }
  const ahead = new RegExp(AHEAD)
  ahead.lastIndex = start
  for (let match = ahead.exec(source); match !== null; match = ahead.exec(source)) {
    start = ahead.lastIndex
    isSkippable = match[3] === '&&' && (isSkippable || (match[1] === undefined && match[2] === undefined))
  }
  return { start, isSkippable }
}

type Opening = { readonly isExported: boolean; /** Where the assignment stands, when it may be skipped. */ readonly skippableAt: number | null }

/** The assignments that open a line, by their names, and the line behind them. */
function openingAssignments(source: string): { readonly assigned: ReadonlyMap<string, Opening>; readonly behind: string } {
  const found: (readonly [string, Opening])[] = []
  const isRunApart = RUNS_APART.test(source)
  const alone = new RegExp(ASSIGNED_ALONE)
  const first = assignmentsStart(source)
  let isSkippable = first.isSkippable
  alone.lastIndex = first.start
  let end = alone.lastIndex
  for (let match = alone.exec(source); match !== null && !(isRunApart && match[3] === '&&'); match = alone.exec(source)) {
    found.push([match[2] as string, { isExported: match[1] !== undefined, skippableAt: isSkippable ? match.index : null }])
    isSkippable &&= match[3] === '&&'
    end = alone.lastIndex
  }
  return { assigned: new Map(found), behind: source.slice(end) }
}

/** Whether only `&&` leads from an assignment that may be skipped to the last use of its name, so that no use runs where it was skipped. */
function isReachedByChain(name: string, source: string, assignedAt: number): boolean {
  const behind = source.slice(assignedAt)
  const uses = [...behind.matchAll(new RegExp(`\\$\\{?${name}(?!\\w)`, 'g'))]
  return !BREAKS_CHAIN.test(behind.slice(0, uses.at(-1)?.index ?? behind.length))
}

/**
 * Writes into a text that a command gives its tool what the line shows for certain of its variables: one text in the whole line, set by an assignment that opens the line, or the value
 * of the session where the line sets none. The rest stays as it is written, and so is not shown.
 */
export function writingShown(source: string, commands: readonly SimpleCommand[]): (text: string) => string {
  let line: ReturnType<typeof shownByLine> | null = null
  const opening = openingAssignments(source)
  // Where a quote or a backslash may keep a `$` from the shell of the line, the shell of the tool reads it: it sees what is exported.
  const isReadByTool = opening.behind.includes("'") || opening.behind.includes('\\$')
  const valueOf = (name: string, text: string): string | null => {
    if (!isOnlyUsed(name, text, false) || !isOnlyUsed(name, source, true)) return null
    const texts = [...new Set((line ??= shownByLine(commands)).textsOf(name))]
    const [only = ''] = texts
    if (texts.length === 1 && only === `\${${name}}`) return NAMES_ENV.test(source) ? null : (OF_THE_SESSION[name]?.() ?? null)
    const assigned = opening.assigned.get(name)
    if (texts.length !== 1 || !PLAIN.test(only) || assigned === undefined || (isReadByTool && !assigned.isExported)) return null
    if (assigned.skippableAt !== null && !isReachedByChain(name, source, assigned.skippableAt)) return null
    return commands.some((one) => one.isApart === undefined && SOURCES.has(effective(one.words)[0] ?? '')) ? null : only
  }
  return (text) => text.replace(NAMED, (written, plain: string | undefined, braced: string | undefined) => valueOf((plain ?? braced) as string, text) ?? written)
}
