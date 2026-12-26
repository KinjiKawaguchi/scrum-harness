/** Reading aids for the shell reader (`shell-words.ts`): where the shells differ on arithmetic, indexes, braces and continued lines, so that the reader can tell a line it cannot read alike. */

/** How far a parenthesis is looked for to tell `((1+2))` from a subshell in a subshell. */
const MOST_ARITHMETIC = 2000

/** Whether `((` at `index` opens arithmetic: the parenthesis that closes the second one has another right after it. */
export const isArithmetic = (source: string, index: number): boolean => arithmeticAt(source, index) === 'yes'
export const isLongArithmetic = (source: string, index: number): boolean => arithmeticAt(source, index) === 'long'

/** Whether `[` at `index` opens an index with a shift or a `#` in it, in front of an assignment. */
export function isUnclearIndex(source: string, index: number): boolean {
  let level = 0
  let isUnclear = false
  for (let at = index; at < source.length; at += 1) {
    if (at > index + MOST_ARITHMETIC) return isUnclear
    const c = source[at] as string
    if (c === '\\') at += 1
    else if (c === '[') level += 1
    else if (c === ']') level -= 1
    else if (c === '#' || (c === '<' && source[at + 1] === '<')) isUnclear = true
    if (level === 0) return isUnclear && /^\]\+?=/.test(source.slice(at, at + 3))
  }
  return false
}

function arithmeticAt(source: string, index: number): 'yes' | 'no' | 'long' {
  if (source[index] !== '(' || source[index + 1] !== '(') return 'no'
  let level = 1
  for (let at = index + 2; at < source.length && at < index + MOST_ARITHMETIC; at += 1) {
    const c = source[at] as string
    if (c === '\\') at += 1
    else if (c === "'" || c === '"') {
      const end = source.indexOf(c, at + 1)
      if (end === -1) return 'no'
      at = end
    } else if (c === '(') level += 1
    else if (c === ')') level -= 1
    if (level === 0) return source[at + 1] === ')' ? 'yes' : 'no'
  }
  return index + MOST_ARITHMETIC < source.length ? 'long' : 'no'
}

/** The flags of zsh that take quotes or escapes out of a text, or make a sign of a number, in front of a text or another expansion: what they give is not read. */
const GIVES_A_TEXT = /\([^)]*[Qg#%][^)]*\)[$:]/y

/** Whether the `${` whose brace is at `index` runs commands (`${ command; }` and `${| command; }` of bash 5.3), which another shell takes for a parameter with an error in it, or gives a text by the flags of zsh. */
export function runsCommands(source: string, index: number): boolean {
  if (source[index] !== '{') return false
  const behind = skipContinued(source, index + 1)
  GIVES_A_TEXT.lastIndex = behind
  return /[\s|]/.test(source[behind] ?? '') || GIVES_A_TEXT.test(source)
}

/** Where a substitution that opens at `index` (at its parenthesis or its backtick) closes, with the quotes in it read as quotes, or -1. */
function endOfSubstitution(text: string, index: number): number {
  const isBacktick = text[index] === '`'
  let level = 1
  for (let at = index + 1; at < text.length; at += 1) {
    const c = text[at] as string
    if (c === '\\') at += 1
    else if (isBacktick) {
      if (c === '`') return at
    } else if (c === "'" || c === '"') {
      const end = text.indexOf(c, at + 1)
      if (end === -1) return -1
      at = end
    } else if (c === '(') level += 1
    else if (c === ')') level -= 1
    if (level === 0) return at
  }
  return -1
}

/**
 * Whether a text of arithmetic may run a command that does not stand in it as a substitution. The shell reads the text once more as arithmetic when its quotes and backslashes are gone, and runs what is a
 * substitution then. A quote inside a substitution keeps its meaning.
 */
function hidesCommand(text: string): boolean {
  let own = ''
  let isQuoted = false
  // In double quotes a single one is a character of the text.
  let isDouble = false
  let depth = 0
  for (let at = 0; at < text.length; at += 1) {
    const c = text[at] as string
    const next = text[at + 1]
    if (c === '"' && !isQuoted) isDouble = !isDouble
    if (c === "'" && !isDouble) {
      // `$'…'` may write any letter by its number.
      if (!isQuoted && text[at - 1] === '$' && /^[^']*\\/.test(text.slice(at + 1))) return true
      isQuoted = !isQuoted
    } else if (c === '\\' && !isQuoted) {
      own += next ?? ''
      at += 1
    } else if (!isQuoted && (c === '`' || (c === '$' && next === '('))) {
      const end = endOfSubstitution(text, c === '`' ? at : at + 1)
      if (end === -1) return true
      own += '0'
      at = end
    } else {
      if (c === '[') depth += 1
      else if (c === ']') depth -= 1
      // Bash runs a process substitution in an index.
      else if (depth > 0 && (c === '<' || c === '>') && next === '(') return true
      if (c !== '"' && c !== '\\') own += c
    }
  }
  return /`|\$(?:\w*|\{\w+\})\(/.test(own)
}

/**
 * Whether the shells may end the arithmetic that opens at `index` (`((` or `[`) at different places: a quote in it is a character of its own to zsh and quotes to bash. It is so when the end that is
 * found with the quotes read as text is not the one that is found with them read as quotes. It is unclear, too, where it may run a command that is not read.
 */
export function isUnclearArithmetic(source: string, index: number): boolean {
  const [open, close] = source[index] === '[' ? ['[', ']'] : ['(', ')']
  const from = open === '[' ? index + 1 : index + 2
  if (open === '(' && (source[index] !== '(' || source[index + 1] !== '(')) return false
  const endOf = (isQuoting: boolean): number => {
    let level = 1
    for (let at = from; at < source.length && at < index + MOST_ARITHMETIC; at += 1) {
      const c = source[at] as string
      if (c === '\\') at += 1
      else if (isQuoting && (c === "'" || c === '"')) {
        const end = source.indexOf(c, at + 1)
        if (end === -1) return -1
        at = end
      } else if (c === open) level += 1
      else if (c === close) level -= 1
      if (level === 0) return open === '[' || source[at + 1] === ')' ? at : -1
    }
    return -1
  }
  const end = endOf(false)
  if (end !== endOf(true)) return true
  // A comment sign, a shift by a substitution, or a parenthesis, a backslash or another parameter in a parameter: a shell that looks for the end by counting parentheses finds another one than a shell that reads the commands in it.
  return end !== -1 && (/(?:^|\s)#|<<\s*\$\(|\$\{[^}]*(?:[()\\]|\$\{|$)/.test(source.slice(from, end)) || hidesCommand(source.slice(from, end)))
}

/** Whether the parenthesis at `index` closes in front of the next brace, with nothing in between that the shells could read in different ways. */
export function closesBeforeBrace(source: string, index: number): boolean {
  const brace = source.indexOf('}', index)
  const text = brace === -1 ? '' : source.slice(index, brace)
  return /^\([^()#\\]*\)/.test(text)
}

/** The text behind the first parenthesis that closes more than was opened, or null when there is none. */
export function behindParenthesis(text: string): string | null {
  let level = 0
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '(') level += 1
    else if (text[at] === ')') level -= 1
    if (level < 0) return text.slice(at + 1)
  }
  return null
}

/** The index after any lines continued with a backslash that start at `index`. */
export function skipContinued(source: string, index: number): number {
  let at = index
  while (source[at] === '\\' && source[at + 1] === '\n') at += 2
  return at
}

/** A descriptor that a redirection copies or closes (`1`, `12`, `1-`, `-`), of any length, with nothing glued to it. */
const DESCRIPTOR = /(?:\d+-?|-)(?=[\s;&|()<>]|$)/y

/**
 * What stands behind the `>` or `<` of a redirection, from `from`: where its operator ends, and whether a descriptor, or the `-` that closes one, is all that follows an `&` (then no file is named).
 * Null where the shells differ, or where more is glued to a descriptor: zsh takes a `!` and `>>&` for a part of the operator, and bash does not.
 */
export function redirectOperator(source: string, from: number): { readonly end: number; readonly isDescriptor: boolean } | null {
  let end = skipContinued(source, from)
  while (source[end] === '>' || source[end] === '|') end = skipContinued(source, end + 1)
  if (source[end] === '!') return null
  if (source[end] !== '&') return { end, isDescriptor: false }
  if (source[end - 1] === '>' && source[end - 2] === '>') return null
  end = skipContinued(source, end + 1)
  if (source[end] === '|' || source[end] === '!' || source[end] === '>') return null
  while (source[end] === ' ' || source[end] === '\t') end = skipContinued(source, end + 1)
  DESCRIPTOR.lastIndex = end
  const descriptor = DESCRIPTOR.exec(source)
  if (descriptor === null && /[\d-]/.test(source[end] ?? '')) return null
  return descriptor === null ? { end, isDescriptor: false } : { end: end + descriptor[0].length, isDescriptor: true }
}

/**
 * Whether the shells differ on `#` at `index`, where a word could start: it opens a comment after a blank, a line break, `;` or `&`, but zsh takes it for a part of a pattern after a parenthesis or a `|`
 * (`*(#qN)`, `[[ a == (#i)A ]]`), and after a redirection such as `2>&1` or a process substitution it goes on with a word.
 */
export function isUnclearComment(source: string, index: number): boolean {
  // A line continued with a backslash is no break: what stands in front of it is.
  const joined = (at: number): number => {
    let before = at
    while (source[before] === '\n' && source[before - 1] === '\\') before -= 2
    return before
  }
  let before = joined(index - 1)
  if (before >= 0 && !/[ \t\n;&]/.test(source[before] as string)) return true
  while (before >= 0 && (source[before] === ' ' || source[before] === '\t')) before = joined(before - 1)
  return source[before] === '(' || source[before] === '|'
}
