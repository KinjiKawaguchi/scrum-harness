import { toolOf } from './tool-names.ts'

/**
 * What awk writes to and runs by names that its code does not spell: `print > $1` writes the file that its input names. A name that the code spells as one text is judged where the
 * words of a command are.
 */

/** What the code of awk does to open a file of its own: a print or printf redirected or piped, a pipe into `getline`, or a call of `system`. A comparison (`$3 > 100`) or a pattern with a bar is not. */
export const AWK_OPENS_A_FILE = /\bprintf?\b[^;}\n]*[>|]|\|\s*getline|\bsystem\s*\(/
/** The same where the line names a guarded file itself: its code is not told apart by what stands before the `>`, since a string or a brace in front of it hides it. */
export const AWK_MAY_OPEN_A_FILE = /[>|]|\bsystem\s*\(/

/** Whether awk is given its program on its input (`-f -`, `-f /dev/stdin`). */
export const readsAwkCodeFromInput = (words: readonly string[]): boolean =>
  toolOf(words[0] ?? '') === 'awk' && words.some((word, index) => (word === '-f' && (['-', '/dev/stdin', '/dev/fd/0'].includes(words[index + 1] ?? '') || ['()', '<()'].includes(words[index + 1] ?? '') || (words[index + 1] ?? '').startsWith('<('))) || ['-f-', '--file=-', '--file=/dev/stdin', '--file=/dev/fd/0'].includes(word))

/** Behind these words a slash starts a pattern; behind any other name it divides. */
const BEFORE_A_PATTERN = /(?:^|[^\w$])(?:print|printf|return|case|else|do)$/
/** Behind these a slash may do either. */
const MAY_DO_EITHER = /(?:\)|\+\+|--|(?:^|[^\w$])(?:length|getline|exit|next))\s*$/
const PRINT = /\bprintf?\b/
/** A target of `print` that is more than one plain text, in one statement. */
const OTHER_TARGET = /(?:>|(?<!\|)\|(?!\|)&?)\s*(?!\s|>|&|""\s*(?:\n|$))/
const RUNS_OTHERWISE = /\bsystem\s*\(\s*(?!\s|""\s*\))|(?<!\|)\|&?\s*getline\b|@\s*\w+\s*\(/
/** A command that is one plain text, read from. */
const READS_FROM_TEXT = /(?<=(?:^|[;{}(=!\n]|&&|\|\|)\s*)""\s*\|&?\s*getline\b/g
/** What code may do whose texts and patterns cannot be told apart. */
const MAY_RUN = /\bsystem\b|\bgetline\b|@/

const TEXT = /"(?:[^"\\]|\\.)*"/sy
/** A set in a pattern is read where every awk ends it at the same sign: no slash stands in it, and no `]` at its start. */
const SET = String.raw`\[(?!\^?\])(?:\[:[a-z]+:\]|[^\][/\\\n]|\\.)+\]`
const PATTERN = new RegExp(String.raw`/(?:[^/\\\n[]|\\.|${SET})+/`, 'y')
/** A backslash with which a line goes on in the next: some awks take spaces, a carriage return and a note behind it. */
const GOES_ON = /\\[ \t\r]*(?:#[^\n]*)?\n/y
const NOTE = /#[^\n]*/y
/** The most signs that are looked at in front of a slash. */
const MOST_AROUND = 200

/** Whether a slash behind this code divides: behind a value. */
function dividesBehind(code: string): boolean {
  const last = code.replace(/ $/, '')
  return /(?:[\w."\])]|\+\+|--)$/.test(last) && !BEFORE_A_PATTERN.test(last)
}

/** The code with each plain text as `""`, any other text and each pattern as `x`, and without its notes, or null where they cannot be told apart. */
function withoutTexts(code: string): string | null {
  const parts: string[] = []
  // The last signs of what is put out: a slash is read by what stands in front of it.
  let before = ''
  const put = (part: string): void => {
    parts.push(part)
    before = (before + part).slice(-MOST_AROUND)
  }
  for (let at = 0; at < code.length; ) {
    const sign = code[at] as string
    // A pattern needs a second slash: without one it divides.
    if (sign === '/' && MAY_DO_EITHER.test(before) && code.includes('/', at + 1)) return null
    const kind = sign === '"' ? TEXT : sign === '#' ? NOTE : sign === '/' && !dividesBehind(before) ? PATTERN : null
    if (kind === null) {
      GOES_ON.lastIndex = at
      const goingOn = GOES_ON.exec(code)?.[0]
      const isSpace = goingOn !== undefined || sign === ' ' || sign === '\t' || sign === '\r'
      // One space for many, so that what stands in front of them stays in sight.
      if (!isSpace || !before.endsWith(' ')) put(isSpace ? ' ' : sign)
      at += goingOn?.length ?? 1
      continue
    }
    kind.lastIndex = at
    const found = kind.exec(code)?.[0]
    if (found === undefined) return null
    put(kind === NOTE ? '' : kind === TEXT && !found.includes('\\') ? '""' : ' x ')
    at += found.length
  }
  return parts.join('')
}

/** The code without what stands in parentheses, where `>` compares. */
function withoutGroups(code: string): string {
  let depth = 0
  let out = ''
  for (const sign of code) {
    if (sign === '(') depth += 1
    else if (sign === ')') depth -= 1
    else if (depth === 0) out += sign
    if (sign === ')' && depth === 0) out += '()'
  }
  return out
}

/** Whether a statement prints to what `target` finds: only what stands behind its first `print` can be a target. */
function printsTo(statement: string, target: RegExp): boolean {
  const at = statement.search(PRINT)
  return at >= 0 && target.test(statement.slice(at))
}

/** Whether code of awk writes to a file, or runs a command, whose name is not one text in the code. */
export function awkNamesByInput(code: string): boolean {
  const bare = withoutTexts(code)
  if (bare === null) return MAY_RUN.test(code) || printsTo(code, /[>|]/)
  return RUNS_OTHERWISE.test(bare.replace(READS_FROM_TEXT, '')) || withoutGroups(bare).split(/[;}]/).some((statement) => printsTo(statement, OTHER_TARGET))
}
