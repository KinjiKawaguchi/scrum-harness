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

/**
 * Whether the shells may end the arithmetic that opens at `index` (`((` or `[`) at different places: a quote in it is a character of its own to zsh and quotes to bash. It is so when the end that is
 * found with the quotes read as text is not the one that is found with them read as quotes.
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
  return end !== -1 && /(?:^|\s)#|<<\s*\$\(|\$\{[^}]*(?:[()\\]|\$\{|$)/.test(source.slice(from, end))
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
