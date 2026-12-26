import { BEFORE_A_COMMAND, endsBefore, endsInZsh, fromWith } from './loop-heads.ts'
import { ansiQuoted, dollarOfQuote, isBackslashKept, readNextAt, settled } from './shell-escapes.ts'
import { isArithmetic, isLongArithmetic, isUnclearIndex, runsCommands, isUnclearArithmetic, closesBeforeBrace, behindParenthesis, isUnclearComment, redirectOperator, skipContinued } from './shell-unclear.ts'
import { isBalanced, withNamesEnded } from './written-part.ts'
/**
 * A command line of the shell cut into the simple commands it runs, each with its words and the targets of its output redirects, the way a person reads it:
 * quotes and backslashes are removed from the words (`s""crum` is `scrum`), a command is cut at `;`, `&`, `|`, a newline, a parenthesis, a backtick and
 * `$(`, but not inside quotes, a here-document's body is not read as commands, and a command substitution is a command of its own and leaves `$()` in the word it
 * stood in. It is not a shell: it reads enough to tell what a command starts with, which is all the guard needs, and it never runs anything.
 */
export type SimpleCommand = { readonly words: readonly string[]; readonly redirects: readonly string[]; /** The places of the words the shell puts the value of a variable or the output of a command into, in quotes or not */ readonly filled?: readonly number[]; /** Whether its output goes into the next command (`|`) */ readonly isPiped?: true; /** Whether it is one that `xargs` runs with words of its input: what the line does not show of them is not held against it */ readonly isGiven?: true; /** Whether those words stand behind the command although `xargs` is told to put each in the place of a mark: where it takes a mark, it puts none there */ readonly isGivenBehind?: true; /** The files its input is read from (`< file`) */ readonly inputs?: readonly string[]; /** The bodies of the here-documents it opens, in order, each up to the line that is its delimiter word as the shell reads it */ readonly heredocs?: readonly string[]; /** The places in `words` of the words the shell goes on to expand into other words when it runs the command: a substitution, a glob or a brace that is not in quotes, or all of an array in quotes (what such a word is, is not in the text) */ readonly expanding?: readonly number[]; /** Which subshells, command substitutions and backticks it runs in, outermost first (the ids are unique in the line); none when it runs at the top. What it changes in its shell, such as the working folder, does not reach the shell around it */ readonly scope?: readonly string[]; /** Whether it is only an argument of a command that runs none of its words (the folder a `cd` names, a file that `stat` is given), read as a command in case the name of that command has another meaning */ readonly isOnlyNamed?: true; /** Whether it was read out of the words of a command that is given text on its input, which it then reads */ readonly isFed?: true; /** Whether the shell reads its input from elsewhere behind it, by an `exec` in a text that it reads itself (`eval`, `trap`, an alias) */ readonly isInputSet?: true; /** Whether it is the name in front of a `()`, which makes a function of what follows */ readonly definesFunction?: true; /** Set where one command of the shell is read as more than one: `head` is a part that the next one stands behind in the same words (`repeat 2`, `for x`), and `whole` all of the words as one command, in front of the parts */ readonly piece?: 'head' | 'whole' }

type Out = SimpleCommand[]
const SUBSTITUTION = '$()'
/** `[(r)a]` with nothing in it that the shell would end a word at, or read as a command. */
const INDEX_WITH_FLAGS = /\[\([^()[\]\s;&|<>"'`\\]*\)[^()[\]\s;&|<>"'`\\]*\]/y
/** What stands behind a `$` that the shell puts a value in place of. */
const FILLS = /[\w{@*#?!=~^-]/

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

/** Whether nothing but blanks and line breaks stands between a `(` and its `)`, from behind the `(`. */
const closesAtOnce = (source: string, from: number): boolean => {
  const blanks = /(?:\s|\\\n)*\)/y
  blanks.lastIndex = from
  return blanks.test(source)
}

function readCommandsAt(reader: Reader, nested: boolean): void {
  const { source } = reader
  let words: string[] = []
  let redirects: string[] = []
  let inputs: string[] = []
  let word = ''
  /** The places in the word where a quote opened, a double one closed or a backslash stood: a name in front of one ends there. (What stands in single quotes is text, and another shell may read it.) */
  let seams: number[] = []
  const seam = (): void => {
    seams.push(word.length)
  }
  let hasWord = false
  /** Whether an index of zsh with flags starts here, behind the name of a variable: it is a part of the word. */
  const isIndexWithFlags = (name: string): boolean => {
    INDEX_WITH_FLAGS.lastIndex = reader.index
    return /\$[\p{L}_][\p{L}\p{N}_]*$/u.test(name) && INDEX_WITH_FLAGS.test(source)
  }
  let target: 'word' | 'redirect' | 'input' = 'word'
  // The here-documents opened on the line, whose bodies start on the next one: the delimiter (null when no line can be it), whether tabs in front of its line are ignored, and where the body goes.
  const pending: { readonly delimiter: string | null; readonly isQuoted: boolean; readonly isTabbed: boolean; readonly sink: string[] }[] = []
  let opened: string[] | null = null

  // The words of the command that had a quote or a backslash in them: `"esac"` is no end of a `case`.
  const quoted = new Set<number>()
  let isWordQuoted = false
  // The words of the command that the shell expands into other words, and whether the word being read is one.
  const expanding = new Set<number>()
  let isWordExpanding = false
  const filled = new Set<number>()
  let isWordFilled = false
  // The parentheses opened here and not closed yet.
  let open = 0
  // Whether what is read stands between `[[` and `]]` (a `]]` in a parenthesis of the pattern does not end it), where zsh takes a `#` for a part of a pattern.
  let isInTest = false
  let testOpen = 0
  // Whether the `[[` that is open is a command of its own, and not a word of another one.
  let isTestCommand = false
  // Where the first word of the command stands that is no syntax in front of it, and whether what is read is the head of a loop or a condition that has ended: the next word starts a command.
  let from = -1
  let isHeadEnded = false
  // A command whose words are cut in more than one, whole, and where its first part stands among the commands. The shells do not cut in the same places, so it stands in front of its parts.
  let whole: { readonly at: number; readonly isBehindPipe: boolean; readonly words: string[]; readonly expanding: number[]; readonly filled: number[] } | null = null
  // Whether a pipe stands in front of the command that is being read: what comes through it reaches the body of a loop as well as its head.
  let isBehindPipe = false
  // Whether the command being read is the name of a function (`f ()`): zsh takes no name in front of the `()` too.
  let isDefinition = false
  /** What was waited for in front of the last `<` or `>`: a word of the command, or the file of a redirection before it. */
  let waited: 'word' | 'redirect' | 'input' = 'word'
  // Whether the file of a redirection is opened to be written and read at once, as the input (`<> file`).
  let isBoth = false
  const endWord = (): void => {
    if (!hasWord) return
    word = settled(withNamesEnded(word, seams))
    seams = []
    if (target === 'redirect') {
      redirects.push(word)
      if (isBoth) inputs.push(word)
    }
    else if (target === 'input') inputs.push(word)
    else if (target === 'word') {
      const head = { words, from, quoted }
      const isBrace = endsInZsh(head)
      if (isBrace || isHeadEnded || endsBefore(head, word, isWordQuoted)) {
        if (isBrace) words.pop()
        pushHead()
        if (isBrace) {
          words.push('}')
          pushHead()
        }
      }
      const nextFrom = fromWith({ words, from, quoted }, word, isWordQuoted)
      if (isWordQuoted) quoted.add(words.length)
      else if (word === '[[') {
        if (!isInTest) {
          testOpen = open
          isTestCommand = from === -1
        }
        isInTest = true
      } else if (word === ']]' && open <= testOpen) {
        isHeadEnded = isInTest && isTestCommand
        isInTest = false
      }
      from = nextFrom
      if (isWordExpanding) expanding.add(words.length)
      if (isWordFilled) filled.add(words.length)
      words.push(word)
    }
    target = 'word'
    isBoth = false
    word = ''
    hasWord = false
    isWordQuoted = false
    isWordExpanding = false
    isWordFilled = false
  }
  /**
   * A `case` in a substitution: its patterns end in a `)` too, and the shells have so many ways to write one that the end of the substitution is not looked for. The word counts in any place of the
   * command, since zsh takes a command after more words than the reader knows. What makes it one is the `in` or the `{` after its word, on the same line or a later one, or a word that is a substitution.
   */
  const hasCase = (): boolean =>
    words.some((one, index) => one === 'case' && !quoted.has(index) && (words[index + 2] === 'in' || words[index + 2]?.startsWith('{') === true || (words.length <= index + 2 && (source[reader.index] === '(' || startsList(source, reader.index)))))
  /** Whether a word that starts here would be the program of the command: nothing but keywords (and `for`) and assignments stands before it, and no file is waited for. Only there is `((` an arithmetic command. */
  /** Whether a command starts here, by all words of the command, those of its head too: `((` behind any other head is read as the commands that may stand in it. */
  const isAtCommand = (): boolean => target === 'word' && [whole?.words ?? [], words].every((some) => some.every((one) => BEFORE_A_COMMAND.has(one) || one === 'for' || /^[A-Za-z_]\w*(?:\[.*\])?\+?=/s.test(one)))
  /** Whether `((` may open arithmetic here for one of the shells: behind a head, and behind a word that may have a name or an option behind it. */
  const mayBeArithmetic = (): boolean => whole !== null || isAtCommand() || words.slice(-2).some((one) => ['coproc', 'function', 'time'].includes(one))
  /** What a command has besides its words, as it is read so far. */
  const restOf = (isPiped: boolean, marked: { readonly expanding: readonly number[]; readonly filled: readonly number[] }): Omit<SimpleCommand, 'words'> => ({ redirects, ...(isPiped ? { isPiped } : {}), ...(inputs.length === 0 ? {} : { inputs }), ...(opened === null ? {} : { heredocs: opened }), ...(marked.expanding.length === 0 ? {} : { expanding: marked.expanding }), ...(marked.filled.length === 0 ? {} : { filled: marked.filled }), ...(reader.scope.length === 0 ? {} : { scope: reader.scope }) })
  const addToWhole = (): void => {
    const start = whole?.words.length ?? 0
    for (const place of expanding) whole?.expanding.push(start + place)
    for (const place of filled) whole?.filled.push(start + place)
    for (const one of words) whole?.words.push(one)
  }
  /** Puts what is read so far among the commands as the head of a loop or a condition. The files that are named in it or in front of it are those of the body, and a `()` behind the next word makes a function of that word. */
  const pushHead = (): void => {
    whole ??= { at: reader.out.length, isBehindPipe, words: [], expanding: [], filled: [] }
    addToWhole()
    const kept = { redirects, inputs, opened, isDefinition }
    redirects = []
    inputs = []
    opened = null
    isDefinition = false
    pushCommand(isBehindPipe, 'head')
    ;({ redirects, inputs, opened, isDefinition } = kept)
  }
  const endCommand = (isPiped = false): void => {
    endWord()
    if (whole !== null) {
      addToWhole()
      reader.out.splice(whole.at, 0, { words: whole.words, ...restOf(isPiped || whole.isBehindPipe, whole), piece: 'whole' })
    }
    whole = null
    pushCommand(isPiped)
  }
  /** Puts the command that is read so far among the commands, and starts the next one. */
  const pushCommand = (isPiped: boolean, piece?: 'head'): void => {
    if (nested && hasCase()) {
      reader.isTooDeep = true
      reader.index = source.length
    }
    if (words.length > 0 || redirects.length > 0 || inputs.length > 0 || opened !== null || isDefinition) {
      reader.out.push({ words, ...restOf(isPiped, { expanding: [...expanding], filled: [...filled] }), ...(isDefinition ? { definesFunction: true as const } : {}), ...(piece === undefined ? {} : { piece }) })
      isBehindPipe = isPiped
    } else if (isPiped && reader.out.length > 0) {
      // The pipe stands behind the end of a group: the last command in it prints into the pipe, too.
      reader.out.push({ ...(reader.out.pop() as SimpleCommand), isPiped })
      isBehindPipe = true
    }
    opened = null
    isDefinition = false
    from = -1
    isHeadEnded = false
    words = []
    quoted.clear()
    expanding.clear()
    filled.clear()
    redirects = []
    inputs = []
    target = 'word'
  }
  const substitution = (): void => {
    word += SUBSTITUTION
    hasWord = true
    isWordFilled = true
  }
  /** The word after `<<` as the shell takes it for a delimiter: quotes and backslashes taken off, and a continued line joined. It is null when it has a newline in it, which no line is. */
  const readDelimiter = (): { readonly text: string | null; readonly isQuoted: boolean; readonly isAmbiguous: boolean } => {
    let text = ''
    let isQuoted = false
    let isAmbiguous = false
    while (reader.index < source.length) {
      const c = source[reader.index] as string
      const next = source[reader.index + 1]
      if (c === '\\') {
        if (next !== '\n') {
          text += next ?? ''
          isQuoted = true
        }
        reader.index += 2
      } else if (c === "'") {
        isQuoted = true
        const close = source.indexOf("'", reader.index + 1)
        text += source.slice(reader.index + 1, close === -1 ? source.length : close)
        reader.index = close === -1 ? source.length : close + 1
      } else if (c === '"') {
        isQuoted = true
        reader.index += 1
        while (reader.index < source.length && source[reader.index] !== '"') {
          const d = source[reader.index] as string
          const after = source[reader.index + 1] ?? ''
          if (d === '\\' && after === '\n') reader.index += 2
          else if (d === '\\' && '$`"\\'.includes(after)) {
            text += after
            reader.index += 2
          } else {
            text += d
            reader.index += 1
          }
        }
        reader.index += 1
      } else if (c === '$' && (next === "'" || next === '"')) {
        // bash takes `$"` for a quote and zsh for a variable followed by a quote, so the line that ends the body is not the same.
        if (next === '"') isAmbiguous = true
        // A `$'...'` word with an escape in it stands for the text that the escape makes, which the shells do not all make the same way.
        if (next === "'" && source.slice(reader.index + 2, source.indexOf("'", reader.index + 2) === -1 ? source.length : source.indexOf("'", reader.index + 2)).includes('\\')) isAmbiguous = true
        isQuoted = true
        reader.index += 1
      } else if (c === '`' || (c === '$' && next === '(')) {
        // The word is what a command prints: no line can be told to be its end.
        isAmbiguous = true
        reader.index += 1
      } else if (/[\s;&|()<>]/.test(c)) break
      else {
        text += c
        reader.index += 1
      }
    }
    return { text: text.includes('\n') ? null : text, isQuoted, isAmbiguous }
  }
  /** The commands that a body expands: those of its `$(...)` and backticks, which are commands of their own. */
  const readExpansions = (body: string): void => {
    const bodyReader = new Reader(body, reader.depth)
    bodyReader.scope = [...reader.scope, `${(reader.count += 1)}h`]
    while (bodyReader.index < body.length) {
      const c = body[bodyReader.index] as string
      if (c === '\\') bodyReader.index += 2
      else if (c === '$' && runsCommands(body, skipContinued(body, bodyReader.index + 1))) {
        bodyReader.isTooDeep = true
        bodyReader.index = body.length
      }
      else if (c === '$' && body[bodyReader.index + 1] === '(') {
        bodyReader.index += 2
        const outer = bodyReader.scope
        bodyReader.scope = [...outer, `${(bodyReader.count += 1)}s`]
        readCommands(bodyReader, true)
        bodyReader.scope = outer
      } else if (c === '`') {
        const close = backtickEnd(body, bodyReader.index + 1)
        const nestedReader = new Reader(unescaped(body.slice(bodyReader.index + 1, close === -1 ? body.length : close)), bodyReader.depth)
        nestedReader.scope = [...bodyReader.scope, `${(bodyReader.count += 1)}b`]
        readCommands(nestedReader, false)
        bodyReader.out.push(...nestedReader.out)
        if (nestedReader.isTooDeep) bodyReader.isTooDeep = true
        bodyReader.index = close === -1 ? body.length : close + 1
      } else bodyReader.index += 1
    }
    reader.out.push(...bodyReader.out)
    if (bodyReader.isTooDeep) reader.isTooDeep = true
  }
  /** Moves past blanks and continued lines. */
  const skipBlanks = (): void => {
    while (source[reader.index] === ' ' || source[reader.index] === '\t' || (source[reader.index] === '\\' && source[reader.index + 1] === '\n')) reader.index += source[reader.index] === '\\' ? 2 : 1
  }
  /** Reads the bodies of the here-documents opened on the line that ended: each to the line that is its delimiter (or to the end when none is). */
  const readHeredocs = (): void => {
    for (const { delimiter, isQuoted, isTabbed, sink } of pending.splice(0)) {
      const body: string[] = []
      let isEnded = false
      let isUnclear = false
      while (reader.index < source.length) {
        const parts: string[] = []
        for (;;) {
          const end = source.indexOf('\n', reader.index)
          const part = source.slice(reader.index, end === -1 ? source.length : end)
          reader.index = end === -1 ? source.length : end + 1
          const isContinued = !isQuoted && end !== -1 && (/\\*$/.exec(part) as RegExpExecArray)[0].length % 2 === 1
          parts.push(isContinued ? part.slice(0, -1) : part)
          if (!isContinued || reader.index >= source.length) break
        }
        const line = parts.join('')
        const withoutTabs = (text: string): string => (isTabbed ? text.replace(/^\t+/, '') : text)
        if (withoutTabs(line) === delimiter) {
          isEnded = true
          break
        }
        // A line that starts with the delimiter and goes on (`E )`, `Ex)`), which bash takes for the last one when the parenthesis is on it, or a last line that is joined to the line before it.
        if (delimiter !== null && ((delimiter !== '' && withoutTabs(line).startsWith(delimiter)) || (parts.length > 1 && withoutTabs(parts.at(-1) as string).startsWith(delimiter)))) isUnclear = true
        body.push(line)
      }
      // In a substitution bash also ends a here-document that has no last line of its own at the parenthesis, and goes on behind it: the line is not read.
      if (nested && (!isEnded || isUnclear)) {
        reader.isTooDeep = true
        reader.index = source.length
      }
      sink.push(body.join('\n'))
      // The bash of macOS (3.2) ends the substitution at a parenthesis in the body and goes on behind it, so what stands there is judged as commands too.
      const behind = nested ? behindParenthesis(body.join('\n')) : null
      if (behind !== null) {
        const older = new Reader(behind)
        older.depth = reader.depth
        readCommands(older, false)
        reader.out.push(...older.out)
      }
      // The body of a here-document whose delimiter is not quoted is expanded: what it substitutes runs.
      if (!isQuoted) readExpansions(body.join('\n'))
    }
  }
  /** The text between double quotes up to `close`: the quote that ends it, or the brace of a parameter that stands in it, whose own quotes open and close inside it. */
  const readDouble = (close: '"' | '}' = '"'): void => {
    if (close === '"') seam()
    reader.index += 1
    hasWord = true
    while (reader.index < source.length && source[reader.index] !== close) {
      const c = source[reader.index] as string
      if (c === '$') {
        const behind = skipContinued(source, reader.index + 1)
        const isPair = source[behind] === '$'
        const opened = source[isPair ? skipContinued(source, behind + 1) : behind]
        // The shells do not agree on a `$`, a continued line and a `(` or `{`, nor on the same behind `$$`, so where the quote ends is not the same: the line is not read.
        if ((behind > reader.index + 1 || isPair) && (opened === '(' || opened === '{')) {
          reader.isTooDeep = true
          reader.index = source.length
          return
        }
        if (!isPair && (runsCommands(source, behind) || ((opened === '(' || opened === '[') && isUnclearArithmetic(source, behind)))) {
          reader.isTooDeep = true
          reader.index = source.length
          return
        }
        reader.index = behind - 1
        if (isPair) {
          word += '$$'
          reader.index += 2
          continue
        }
      }
      if (close === '}' && c === '$' && source[reader.index + 1] === '"') {
        readTranslated()
        continue
      }
      if (close === '}' && c === '"') {
        readDouble()
        continue
      }
      if (close === '}' && c === "'") {
        // A single quote in it stands for itself to one shell and quotes to another: it is read only where that makes no difference.
        const end = source.indexOf("'", reader.index + 1)
        if (end === -1 || /["'}`$\\]/.test(source.slice(reader.index + 1, end))) {
          reader.isTooDeep = true
          reader.index = source.length
          return
        }
        word += source.slice(reader.index, end + 1)
        reader.index = end + 1
        continue
      }
      if (c === '\\') {
        // Between double quotes the shell takes out a backslash with the line break behind it, and a backslash in front of `$`, a backtick, `"` or `\\`: in front of anything else it stays. In the braces of a parameter the closing brace is one more that it is taken out in front of.
        const isLeft = !`\n$\`"\\${close}`.includes(source[reader.index + 1] ?? '')
        if (source[reader.index + 1] !== '\n') word += `${isLeft && isBackslashKept() ? '\\' : ''}${source[reader.index + 1] ?? ''}`
        reader.index += 2
      } else if (c === '$' && source[reader.index + 1] === '(') {
        // Arithmetic has no comments and no here-documents in it.
        readDollarParenthesis()
      } else if (c === '`') {
        readBacktick()
      } else {
        // All the words of the parameters or of an array, in quotes, are still words of their own, and so can be what `${` gives when a plain name does not follow it (`${@}`, `${!X}`, the flags of zsh).
        if (c === '$' && source[reader.index + 1] === '{' && !/[\w#}]/.test(source[reader.index + 2] ?? '')) isWordExpanding = true
        if ((c === '$' && (source[reader.index + 1] === '@' || source[reader.index + 1] === '*')) || ((c === '@' || c === '*') && word.endsWith('['))) isWordExpanding = true
        if (c === '$' && FILLS.test(source[reader.index + 1] ?? '')) isWordFilled = true
        word += c
        reader.index += 1
        if (c === '$' && source[reader.index] === '{') {
          if (reader.depth >= MOST_DEPTH) {
            reader.isTooDeep = true
            reader.index = source.length
            return
          }
          reader.depth += 1
          word += '{'
          readDouble('}')
          word += '}'
          reader.depth -= 1
        }
      }
    }
    // A parameter that does not end is not read to an end by any shell.
    if (close === '}' && reader.index >= source.length) reader.isTooDeep = true
    if (close === '"') seam()
    reader.index += 1
  }
  const readBacktick = (): void => {
    const close = backtickEnd(source, reader.index + 1)
    const inner = unescaped(source.slice(reader.index + 1, close === -1 ? source.length : close))
    const nestedReader = new Reader(inner, reader.depth)
    nestedReader.scope = [...reader.scope, `${(reader.count += 1)}b`]
    readCommands(nestedReader, false)
    reader.out.push(...nestedReader.out)
    // A backtick that nothing closes was read where the shell does not take it for one.
    if (nestedReader.isTooDeep || close === -1) reader.isTooDeep = true
    reader.index = close === -1 ? source.length : close + 1
    substitution()
  }

  /** `$'...'`. */
  const readAnsi = (): void => {
    const { text, end } = ansiQuoted(source, reader.index + 2)
    seam()
    word += text
    reader.index = end
    hasWord = true
  }
  /** `$"..."`, which bash takes for a text in double quotes that has a translation. */
  const readTranslated = (): void => {
    word += dollarOfQuote()
    reader.index += 1
    readDouble()
  }
  /** A part of a word that ends at `close` and in which nothing but a substitution is a command. */
  const readPart = (close: string, open: string | null): void => {
    let level = 1
    while (reader.index < source.length) {
      const c = source[reader.index] as string
      if (c === '$') {
        const behind = skipContinued(source, reader.index + 1)
        // bash takes `$`, a continued line and `(` for a substitution and zsh does not, so where the quote ends is not the same: the line is not read.
        if (behind > reader.index + 1 && source[behind] === '(') {
          reader.isTooDeep = true
          reader.index = source.length
          return
        }
        if (runsCommands(source, behind) || ((source[behind] === '(' || source[behind] === '[') && isUnclearArithmetic(source, behind))) {
          reader.isTooDeep = true
          reader.index = source.length
          return
        }
        reader.index = behind - 1
      }
      if ((c === '<' || c === '>' || c === '=') && close === '}') {
        const behind = skipContinued(source, reader.index + 1)
        // Some shells take it for the start of a process substitution there and others for text: where the parameter ends is the same only when the parenthesis closes in front of the brace. What stands in it is still read, so that a command in it is named in the refusal.
        if (source[behind] === '(' && (c === '=' || !closesBeforeBrace(source, behind))) reader.isTooDeep = true
        if (source[behind] === '(' && behind > reader.index + 1) {
          reader.isTooDeep = true
          reader.index = source.length
          return
        }
      }
      const next = source[reader.index + 1]
      if (c === '\\') {
        if (next !== '\n') word += next ?? ''
        reader.index += 2
      } else if (c === "'") {
        const end = source.indexOf("'", reader.index + 1)
        word += source.slice(reader.index + 1, end === -1 ? source.length : end)
        reader.index = end === -1 ? source.length : end + 1
      } else if (c === '"') readDouble()
      else if (c === '`') readBacktick()
      else if (c === '$' && next === '$') {
        word += '$$'
        reader.index += 2
      } else if (c === '$' && next === "'") readAnsi()
      else if (c === '$' && next === '"') readTranslated()
      else if (c === '$' && next === '(') readDollarParenthesis()
      else if ((c === '<' || c === '>' || c === '=') && next === '(' && close === '}') readDollarParenthesis()
      else if (c === '$' && next === '{') readBraces()
      else {
        reader.index += 1
        if (c === open) level += 1
        if (c === close) level -= 1
        if (level === 0) return
        word += c
      }
    }
    // A part that nothing closes: the shells do not agree on where they give it up.
    reader.isTooDeep = true
  }
  const readBraces = (): void => {
    if (reader.depth >= MOST_DEPTH) {
      reader.isTooDeep = true
      reader.index = source.length
      return
    }
    reader.depth += 1
    word += '${'
    hasWord = true
    reader.index += 2
    const from = word.length
    readPart('}', null)
    // A brace that was in quotes is text. It would end the value at another place for those who read the word.
    if (!isBalanced(word.slice(from))) {
      word = word.slice(0, from) + word.slice(from).replace(/[{}]/g, '')
      seams = seams.filter((at) => at <= from)
    }
    word += '}'
    reader.depth -= 1
  }
  /** `((...))` from its first parenthesis. */
  const readArithmetic = (): void => {
    reader.index += 2
    readPart(')', '(')
    reader.index += 1
  }
  const readDollarParenthesis = (): void => {
    if (isLongArithmetic(source, reader.index + 1)) {
      reader.isTooDeep = true
      reader.index = source.length
      return
    }
    if (isArithmetic(source, reader.index + 1)) {
      reader.index += 1
      readArithmetic()
      return
    }
    reader.index += 2
    const outer = reader.scope
    reader.scope = [...outer, `${(reader.count += 1)}s`]
    readCommands(reader, true)
    reader.scope = outer
    substitution()
  }

  /** Whether the parenthesis at the index opens a process substitution (`<(x)`, `>(x)`, `=(x)`): an operator of one character stands directly in front of it. After a longer operator (`&>`, `>>`, `<>`) it opens a pattern that names a file. */
  const isProcessSubstitution = (): boolean => {
    const beforeContinued = (from: number): number => (source[from] === '\n' && source[from - 1] === '\\' ? beforeContinued(from - 2) : from)
    const at = beforeContinued(reader.index - 1)
    const operator = source[at]
    const before = source[beforeContinued(at - 1)]
    if (operator === '=') return word === '='
    return (operator === '<' || operator === '>') && before !== '>' && before !== '&' && !(operator === '>' && before === '<')
  }

  while (reader.index < source.length) {
    const c = source[reader.index] as string
    if (c === '$') reader.index = skipContinued(source, reader.index + 1) - 1
    if (c === '(' && !hasWord && target === 'word' && (isHeadEnded || endsBefore({ words, from, quoted }, '', false))) pushHead()
    const next = source[reader.index + 1]
    if ((c === '$' && runsCommands(source, reader.index + 1)) || ((c === '$' && (next === '(' || next === '[')) && isUnclearArithmetic(source, reader.index + 1)) || (c === '(' && !hasWord && mayBeArithmetic() && isUnclearArithmetic(source, reader.index))) {
      reader.isTooDeep = true
      reader.index = source.length
      continue
    }
    // An `&` followed by a `>` (also across a line continued with a backslash) makes the operator `&>`.
    const afterAmpersand = c === '&' ? skipContinued(source, reader.index + 1) : reader.index + 1
    const isAmpersandRedirect = c === '&' && source[afterAmpersand] === '>'
    if (c === '$' && FILLS.test(next ?? '')) isWordFilled = true
    if ((c === '\\' && next !== '\n') || c === "'" || c === '"' || (c === '$' && (next === "'" || next === '"'))) isWordQuoted = true
    // What the shell expands into other words when it is not in quotes: a substitution, a variable, a glob or a brace.
    if (c === '$' || c === '`' || c === '{' || c === '*' || c === '?' || c === '[' || c === '^' || (hasWord && (c === '~' || c === '#'))) isWordExpanding = true
    if (c === '$' && next === '$') {
      word += '$$'
      hasWord = true
      reader.index += 2
    } else if (c === '$' && next === "'") readAnsi()
    else if (c === '$' && next === '"') readTranslated()
    else if (c === '$' && next === '{') readBraces()
    else if (c === '$' && next === '[') {
      word += '$'
      hasWord = true
      reader.index += 2
      readPart(']', '[')
    } else if (c === '[' && next === '(' && seams.at(-1) !== word.length && isIndexWithFlags(word)) {
      // Without its parentheses: a word with one is read as code.
      word += source.slice(reader.index, INDEX_WITH_FLAGS.lastIndex).replace(/[()]/g, '')
      reader.index = INDEX_WITH_FLAGS.lastIndex
    } else if (c === '[' && /^[A-Za-z_]\w*$/.test(word) && words.every((one) => BEFORE_A_COMMAND.has(one) || /^[A-Za-z_]\w*(?:\[.*\])?\+?=/s.test(one)) && isUnclearIndex(source, reader.index)) {
      reader.isTooDeep = true
      reader.index = source.length
    } else if (c === '(' && !hasWord && mayBeArithmetic() && isLongArithmetic(source, reader.index)) {
      reader.isTooDeep = true
      reader.index = source.length
    } else if (c === '(' && !hasWord && isAtCommand() && isArithmetic(source, reader.index)) {
      readArithmetic()
      word = ''
      seams = []
      hasWord = false
      isHeadEnded = true
    } else if (c === '\\') {
      if (next !== '\n') {
        seam()
        word += next ?? ''
        hasWord = true
      }
      reader.index += 2
    } else if (c === "'") {
      const close = source.indexOf("'", reader.index + 1)
      seam()
      word += source.slice(reader.index + 1, close === -1 ? source.length : close)
      hasWord = true
      reader.index = close === -1 ? source.length : close + 1
    } else if (c === '"') {
      readDouble()
    } else if (c === '`') {
      readBacktick()
    } else if (c === '$' && next === '(') {
      readDollarParenthesis()
      hasWord = true
    } else if (c === ')') {
      endCommand()
      reader.index += 1
      if (open > 0) {
        open -= 1
        reader.scope = reader.scope.slice(0, -1)
      } else if (nested) return
    } else if (c === '(' && isProcessSubstitution()) {
      // A process substitution is a word of the command: the commands in it are read as commands of their own, and the words of this command go on behind it.
      // Behind a redirection (`> >(x)`) it is the file of that one, not a word of the command.
      if (!hasWord) target = waited
      reader.index += 1
      const outer = reader.scope
      reader.scope = [...outer, `${(reader.count += 1)}s`]
      readCommands(reader, true)
      reader.scope = outer
      word += '()'
      hasWord = true
      isWordExpanding = true
      // A `#` that follows closely is a comment to one shell and a part of the word (or a glob operator) to another.
      if (source[skipContinued(source, reader.index)] === '#') {
        reader.isTooDeep = true
        reader.index = source.length
      }
    } else if (c === '(' || c === ';' || c === '|' || (c === '&' && !isAmpersandRedirect)) {
      // A parenthesis after a word of a command is a pattern of zsh or a process substitution: the words of the command go on behind it, where they are not read.
      if (c === '(' && next !== ')' && !/^[A-Za-z_]\w*\+?=$/.test(word) && (hasWord || target !== 'word' || whole !== null || words.some((one) => !BEFORE_A_COMMAND.has(one)))) {
        // A pattern that stands where a file is written or read (`> (name).json`, `&>(name)`, `>>(name)`, `<>(name)`) names that file.
        word += '()'
        hasWord = true
        isWordExpanding = true
      }
      // `a=()` is an empty list, not a function.
      if (c === '(' && (isWordQuoted || !/^[A-Za-z_]\w*\+?=$/.test(word)) && closesAtOnce(source, reader.index + 1)) isDefinition = true
      // A subshell behind a head reads what comes through the pipe in front of the head.
      endCommand((c === '|' && next !== '|' && source[reader.index - 1] !== '|') || (c === '(' && whole !== null && isBehindPipe))
      if (c === '(') {
        open += 1
        reader.scope = [...reader.scope, `${(reader.count += 1)}g`]
      }
      reader.index += 1
    } else if (c === '\n') {
      endCommand()
      reader.index += 1
      readHeredocs()
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endWord()
      reader.index += 1
    } else if (c === '#' && !hasWord && (isInTest || isUnclearComment(source, reader.index))) {
      reader.isTooDeep = true
      reader.index = source.length
    } else if (c === '#' && !hasWord) {
      const end = source.indexOf('\n', reader.index)
      reader.index = end === -1 ? source.length : end
    } else if (c === '>' || isAmpersandRedirect) {
      // A file descriptor written before the operator (`2>`) is not a word of the command.
      if (hasWord && /^\d+$/.test(word)) {
        word = ''
        hasWord = false
      } else endWord()
      waited = target
      reader.index = afterAmpersand + (c === '&' ? 1 : 0)
      const operator = redirectOperator(source, reader.index)
      if (operator === null) {
        reader.isTooDeep = true
        reader.index = source.length
      } else {
        reader.index = operator.end
        // `2>&1` duplicates a descriptor and writes no file; `>& file` writes one.
        if (!operator.isDescriptor) target = 'redirect'
      }
    } else if (c === '<') {
      const isOfInput = !hasWord || !/^0*[1-9]\d*$/.test(word)
      if (hasWord && /^\d+$/.test(word)) {
        word = ''
        hasWord = false
      } else endWord()
      waited = target
      // A line continued with a backslash is not a break between the two `<` of `<<`.
      const second = skipContinued(source, reader.index + 1)
      if (source[second] === '<' && source[skipContinued(source, second + 1)] !== '<') {
        reader.index = second + 1
        const isTabbed = source[reader.index] === '-'
        if (isTabbed) reader.index += 1
        skipBlanks()
        opened ??= []
        const delimiter = readDelimiter()
        // Behind `<<-` the tabs at the start of a line are ignored, and which of them are part of the word is not told alike.
        if (delimiter.isAmbiguous || (isTabbed && delimiter.text?.includes('\t') === true)) {
          reader.isTooDeep = true
          reader.index = source.length
        }
        pending.push({ delimiter: delimiter.text, isQuoted: delimiter.isQuoted, isTabbed, sink: opened })
      } else if (source[second] === '&') {
        const operator = redirectOperator(source, second)
        reader.index = operator === null ? source.length : operator.end
        if (operator === null) reader.isTooDeep = true
        else if (!operator.isDescriptor) target = 'input'
      } else {
        reader.index = source[second] === '<' ? second + 2 : reader.index + 1
        target = 'input'
        isBoth = isOfInput && source[second] === '>'
      }
    } else {
      word += c
      hasWord = true
      reader.index += 1
    }
  }
  endCommand()
}

/** The index of the backtick that closes one opened before `from`, or -1: one after a backslash does not. */
function backtickEnd(source: string, from: number): number {
  for (let index = from; index < source.length; index += source[index] === '\\' ? 2 : 1) if (source[index] === '`') return index
  return -1
}

/** What a shell reads between backticks: a backslash in front of a backtick, a backslash or a dollar is taken off. */
const unescaped = (inner: string): string => inner.replace(/\\([`\\$])/g, '$1')

/** Whether the first word at `index`, past blanks, line breaks and comments (however many), is the `in` or the opening brace that starts the list of a `case`. */
const LIST_START = /(?:\s|\\\n|#[^\n]*\n)*(?:in(?![\w-])|\{)/y
function startsList(source: string, index: number): boolean {
  LIST_START.lastIndex = index
  return LIST_START.test(source)
}

/** The commands of a line that stands `depth` lines deep in the one that is judged. */
export function simpleCommands(source: string, depth = 0): readonly SimpleCommand[] {
  const reader = new Reader(source)
  readNextAt(depth)
  readCommands(reader, false)
  return reader.isTooDeep ? [...reader.out, { words: [TOO_DEEP], redirects: [] }] : reader.out
}

/** The placeholder a command substitution leaves in a word. */
export const isSubstituted = (word: string): boolean => word.includes('$')
