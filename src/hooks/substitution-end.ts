/** The end of a body cannot be found by counting: it is not closed, or a comment, a here-document or a `case` changes what the characters in it mean. */
export const NO_END = -1

const isWordCharacter = (c: string | undefined): boolean => c !== undefined && /\w/.test(c)

/** The place of the character that closes a double quote that opens in front of `from`, or NO_END. A substitution in it is skipped as a whole. */
function endOfDouble(text: string, from: number): number {
  for (let at = from; at < text.length; at += 1) {
    const c = text[at]
    if (c === '\\') at += 1
    else if (c === '"') return at
    else if (c === '`') at = text.indexOf('`', at + 1) === -1 ? text.length : text.indexOf('`', at + 1)
    else if (c === '$' && text[at + 1] === '(') {
      const end = endOfBody(text, at + 2, ')')
      if (end === NO_END) return end
      at = end
    }
  }
  return NO_END
}

/** Whether a `#` at `at` starts a comment: it stands at the start of a word. */
const startsComment = (text: string, at: number, from: number): boolean => at === from || /[ \t\n;&|(]/.test(text[at - 1] as string)

/**
 * The place of the character that closes the body of a substitution that starts at `from`, `closer` being `)`, `}` or a backtick: quotes and escapes are passed, the brackets that open in it are counted.
 * A body that holds a comment, a here-document or a `case`, and one that is not closed, has NO_END.
 */
export function endOfBody(text: string, from: number, closer: string): number {
  const opener = closer === ')' ? '(' : closer === '}' ? '{' : null
  let level = 0
  for (let at = from; at < text.length; at += 1) {
    const c = text[at] as string
    if (c === '\\') {
      if (closer === '`') return NO_END
      at += 1
    } else if (c === "'") {
      at = text.indexOf("'", at + 1)
      if (at === -1) return NO_END
    } else if (c === '"') {
      at = endOfDouble(text, at + 1)
      if (at === NO_END) return at
    } else if (c === closer && level === 0) return at
    else if (c === '`') {
      at = text.indexOf('`', at + 1)
      if (at === -1) return NO_END
    } else if (c === '#' && startsComment(text, at, from)) return NO_END
    else if (c === '<' && text[at + 1] === '<' && text[at + 2] !== '<' && text[at - 1] !== '<') return NO_END
    else if (c === 'c' && text.startsWith('case', at) && !isWordCharacter(text[at - 1]) && !isWordCharacter(text[at + 4])) return NO_END
    else if (c === opener) level += 1
    else if (c === closer) level -= 1
  }
  return NO_END
}
