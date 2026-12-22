/**
 * A command line of the shell cut into the simple commands it runs, each with its words and the targets of its output redirects, the way a person reads it:
 * quotes and backslashes are removed from the words (`s""crum` is `scrum`), a command is cut at `;`, `&`, `|`, a newline, a parenthesis, a backtick and
 * `$(`, but not inside quotes, a here-document's body is not read as commands, and a command substitution is a command of its own and leaves `$()` in the word it
 * stood in. It is not a shell: it reads enough to tell what a command starts with, which is all the guard needs, and it never runs anything.
 */
export type SimpleCommand = { readonly words: readonly string[]; readonly redirects: readonly string[]; /** The files its input is read from (`< file`) */ readonly inputs?: readonly string[]; /** Which subshells, command substitutions and backticks it runs in, outermost first (the ids are unique in the line); none when it runs at the top. What it changes in its shell, such as the working folder, does not reach the shell around it */ readonly scope?: readonly string[] }

type Out = SimpleCommand[]
const SUBSTITUTION = '$()'

/** How deep substitutions may stand in one another before the line is no longer read. A line that goes deeper is not read at all and is one command, `TOO_DEEP`. */
export const MOST_DEPTH = 64
/** The longest Bash command a session of the team may run: a longer one is refused before any guard reads it, so that no guard's reading can take longer than the hook has. */
export const MOST_COMMAND_CHARACTERS = 200_000
/** The word of the command that stands for a line nested deeper than `MOST_DEPTH`: no real word has a NUL in it. */
export const TOO_DEEP = '\u0000too-deep'

class Reader {
  readonly source: string
  index = 0
  readonly out: Out = []
  depth: number
  isTooDeep = false
  scope: readonly string[] = []
  count = 0
  constructor(source: string, depth = 0) {
    this.source = source
    this.depth = depth
  }
}

/** Reads commands until the end, or until the `)` that closes a substitution when `nested`. Past `MOST_DEPTH` levels of substitution it stops reading and says so. */
function readCommands(reader: Reader, nested: boolean): void {
  if (reader.depth >= MOST_DEPTH) {
    reader.isTooDeep = true
    reader.index = reader.source.length
    return
  }
  reader.depth += 1
  try {
    readCommandsAt(reader, nested)
  } finally {
    reader.depth -= 1
  }
}

function readCommandsAt(reader: Reader, nested: boolean): void {
  const { source } = reader
  let words: string[] = []
  let redirects: string[] = []
  let inputs: string[] = []
  let word = ''
  let hasWord = false
  let target: 'word' | 'redirect' | 'input' = 'word'
  const heredocs: string[] = []

  const endWord = (): void => {
    if (!hasWord) return
    if (target === 'redirect') redirects.push(word)
    else if (target === 'input') inputs.push(word)
    else if (target === 'word') words.push(word)
    target = 'word'
    word = ''
    hasWord = false
  }
  const endCommand = (): void => {
    endWord()
    if (words.length > 0 || redirects.length > 0 || inputs.length > 0) reader.out.push({ words, redirects, ...(inputs.length === 0 ? {} : { inputs }), ...(reader.scope.length === 0 ? {} : { scope: reader.scope }) })
    words = []
    redirects = []
    inputs = []
    target = 'word'
  }
  const substitution = (): void => {
    word += SUBSTITUTION
    hasWord = true
  }
  const skipHeredocs = (): void => {
    for (const delimiter of heredocs.splice(0)) {
      for (;;) {
        if (reader.index >= source.length) return
        const end = source.indexOf('\n', reader.index)
        const line = source.slice(reader.index, end === -1 ? source.length : end)
        reader.index = end === -1 ? source.length : end + 1
        if (line.trim() === delimiter) break
      }
    }
  }
  const readDouble = (): void => {
    reader.index += 1
    hasWord = true
    while (reader.index < source.length && source[reader.index] !== '"') {
      const c = source[reader.index] as string
      if (c === '\\') {
        word += source[reader.index + 1] ?? ''
        reader.index += 2
      } else if (c === '$' && source[reader.index + 1] === '(') {
        reader.index += 2
        const outer = reader.scope
        reader.scope = [...outer, `${(reader.count += 1)}s`]
        readCommands(reader, true)
        reader.scope = outer
        substitution()
      } else if (c === '`') {
        readBacktick()
      } else {
        word += c
        reader.index += 1
      }
    }
    reader.index += 1
  }
  const readBacktick = (): void => {
    const close = source.indexOf('`', reader.index + 1)
    const inner = source.slice(reader.index + 1, close === -1 ? source.length : close)
    const nestedReader = new Reader(inner, reader.depth)
    nestedReader.scope = [...reader.scope, `${(reader.count += 1)}b`]
    readCommands(nestedReader, false)
    reader.out.push(...nestedReader.out)
    if (nestedReader.isTooDeep) reader.isTooDeep = true
    reader.index = close === -1 ? source.length : close + 1
    substitution()
  }

  while (reader.index < source.length) {
    const c = source[reader.index] as string
    const next = source[reader.index + 1]
    if (c === '\\') {
      if (next !== '\n') {
        word += next ?? ''
        hasWord = true
      }
      reader.index += 2
    } else if (c === "'") {
      const close = source.indexOf("'", reader.index + 1)
      word += source.slice(reader.index + 1, close === -1 ? source.length : close)
      hasWord = true
      reader.index = close === -1 ? source.length : close + 1
    } else if (c === '"') {
      readDouble()
    } else if (c === '`') {
      readBacktick()
    } else if (c === '$' && next === '(') {
      reader.index += 2
      const outer = reader.scope
      reader.scope = [...outer, `${(reader.count += 1)}s`]
      readCommands(reader, true)
      reader.scope = outer
      substitution()
    } else if (c === ')' && nested) {
      endCommand()
      reader.index += 1
      return
    } else if (c === '(' || c === ')' || c === ';' || c === '|' || (c === '&' && next !== '>')) {
      endCommand()
      if (c === '(') reader.scope = [...reader.scope, `${(reader.count += 1)}g`]
      if (c === ')') reader.scope = reader.scope.slice(0, -1)
      reader.index += 1
    } else if (c === '\n') {
      endCommand()
      reader.index += 1
      skipHeredocs()
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endWord()
      reader.index += 1
    } else if (c === '#' && !hasWord) {
      const end = source.indexOf('\n', reader.index)
      reader.index = end === -1 ? source.length : end
    } else if (c === '>' || (c === '&' && next === '>')) {
      // A file descriptor written before the operator (`2>`) is not a word of the command.
      if (hasWord && /^\d+$/.test(word)) {
        word = ''
        hasWord = false
      } else endWord()
      reader.index += c === '&' ? 2 : 1
      while (source[reader.index] === '>' || source[reader.index] === '|') reader.index += 1
      if (source[reader.index] === '&' && /[\d-]/.test(source[reader.index + 1] ?? '')) {
        // `2>&1` duplicates a descriptor and writes no file.
        reader.index += 2
      } else target = 'redirect'
    } else if (c === '<') {
      endWord()
      if (next === '<' && source[reader.index + 2] !== '<') {
        reader.index += 2
        if (source[reader.index] === '-') reader.index += 1
        while (source[reader.index] === ' ' || source[reader.index] === '\t') reader.index += 1
        const start = reader.index
        while (reader.index < source.length && !/[\s;&|()<>]/.test(source[reader.index] as string)) reader.index += 1
        heredocs.push(source.slice(start, reader.index).replace(/['"\\]/g, ''))
      } else {
        reader.index += next === '<' ? 3 : 1
        target = 'input'
      }
    } else {
      word += c
      hasWord = true
      reader.index += 1
    }
  }
  endCommand()
}

export function simpleCommands(source: string): readonly SimpleCommand[] {
  const reader = new Reader(source)
  readCommands(reader, false)
  return reader.isTooDeep ? [...reader.out, { words: [TOO_DEEP], redirects: [] }] : reader.out
}

/** The placeholder a command substitution leaves in a word. */
export const isSubstituted = (word: string): boolean => word.includes('$')
