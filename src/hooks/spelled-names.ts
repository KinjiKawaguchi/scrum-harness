/**
 * The other words a command's first word stands for once the shell has expanded it. A guard knows a program by its name, and a name can be written so that the text is not the name: an
 * expansion that is empty or has a default in front of it, behind it or inside it, and a brace that makes several words of one. Each way is given here as the words the line may run as
 * instead, so that a guard judges them as it judges the plain name.
 */

/** The most words that braces are expanded into: a line that makes more is cut there. */
export const MOST_WORDS = 256

/** An expansion that gives nothing, as the reader writes it (`$()` stands for every substitution and backtick), as `$x` and as `${x...}`. */
const EMPTY_EXPANSION = /\$\(\)|\$\{[^}]*\}|\$[A-Za-z_]\w*|\$[0-9@*#?!-]/g
/** An expansion with the word it gives when the variable is empty (`${x:-word}`). */
const DEFAULT_EXPANSION = /\$\{[A-Za-z_]\w*:?[-=]([^}]*)\}/g

/** Whether the `{` at `index` opens braces that the shell expands: it is not the `{` of `${...}`, and it has a comma or `..` in it before its `}`. */
function closeOfBraces(word: string, index: number): number {
  if (word[index - 1] === '$') return -1
  let depth = 0
  let isListed = false
  for (let at = index; at < word.length; at += 1) {
    const c = word[at]
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) return isListed ? at : -1
    } else if (depth === 1 && (c === ',' || (c === '.' && word[at + 1] === '.'))) isListed = true
  }
  return -1
}

/** The alternatives of the braces from `open` to `close`, split at the commas that are in no braces of their own; a range of numbers or letters (`a..e`) is given by its ends and every step. */
function alternativesOf(inner: string): readonly string[] {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let at = 0; at < inner.length; at += 1) {
    if (inner[at] === '{') depth += 1
    else if (inner[at] === '}') depth -= 1
    else if (inner[at] === ',' && depth === 0) {
      parts.push(inner.slice(from, at))
      from = at + 1
    }
  }
  parts.push(inner.slice(from))
  if (parts.length > 1) return parts
  const range = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])$/.exec(inner)
  if (range === null) return parts
  const [first, last] = [range[1] as string, range[2] as string]
  const isNumber = /^-?\d+$/.test(first)
  const [from_, to] = isNumber ? [Number(first), Number(last)] : [first.charCodeAt(0), last.charCodeAt(0)]
  const step = from_ <= to ? 1 : -1
  const out: string[] = []
  for (let value = from_; out.length < MOST_WORDS && (step === 1 ? value <= to : value >= to); value += step) out.push(isNumber ? String(value) : String.fromCharCode(value))
  return out
}

/** The words that the shell makes of one word with braces in it, as many as `MOST_WORDS` at most. */
export function bracesExpanded(word: string): readonly string[] {
  const open = [...word].findIndex((c, index) => c === '{' && closeOfBraces(word, index) !== -1)
  if (open === -1) return [word]
  const close = closeOfBraces(word, open)
  const prefix = word.slice(0, open)
  const suffix = word.slice(close + 1)
  const words: string[] = []
  for (const alternative of alternativesOf(word.slice(open + 1, close))) {
    if (words.length >= MOST_WORDS) return words
    for (const rest of bracesExpanded(`${alternative}${suffix}`)) {
      if (words.length >= MOST_WORDS) return words
      words.push(`${prefix}${rest}`)
    }
  }
  return words
}

/** Whether what the word stands for is not followed here: an expansion with more to it than a plain default (another expansion in it, `+`, a flag, a change of the value), or braces that make more words than are read. */
export function isUnclearName(word: string): boolean {
  if (!word.includes('$') && !word.includes('{')) return false
  const plain = word.replace(/\$\{(?:[A-Za-z_]\w*(?::?[-=][^${}\s]*)?|[0-9@*#?!-]|(?:[A-Za-z_]\w*|[0-9@*])(?:\[[\w@*]+\])?(?:%%?[^${}\s]*|##?[^${}\s]*|:\d+(?::\d+)?)?)\}/g, '')
  return plain.includes('${') || bracesExpanded(word).length >= MOST_WORDS
}

/** What the first word of a command may be run as besides what it says: each is the list of words that stands in its place. Nothing when it is plain. */
export function otherSpellings(word: string): readonly (readonly string[])[] {
  if (!word.includes('$') && !word.includes('{')) return []
  const emptied = word.replace(EMPTY_EXPANSION, '')
  const defaulted = word.replace(DEFAULT_EXPANSION, '$1').replace(EMPTY_EXPANSION, '')
  const spellings = [...new Set([word, emptied, defaulted])].filter((one) => one !== '')
  const lists = spellings.map((one) => bracesExpanded(one))
  const seen = new Set<string>()
  return lists.filter((list) => {
    const key = list.join('\u0000')
    if (key === word || seen.has(key)) return false
    seen.add(key)
    return true
  })
}
