import { type Heredoc, readDelimiter, readHeredocs } from './here-documents.ts'
import { backtickEnd, Reader, unescaped } from './line-reader.ts'
import { BEFORE_A_COMMAND, endsBefore, endsInZsh, fromWith } from './loop-heads.ts'
import { declares, isHead, isListOfLoop, withGroup, WordsWithGroups } from './word-groups.ts'
import { givenInDoubleQuotes, keepQuoted } from './quoted-words.ts'
import { ansiQuoted, dollarOfQuote, isBackslashKept, isJoinedAsZsh, readNextAt, settled } from './shell-escapes.ts'
import { isArithmetic, isLongArithmetic, isUnclearIndex, runsCommands, isUnclearArithmetic, closesBeforeBrace, isUnclearComment, redirectOperator, skipContinued } from './shell-unclear.ts'
import { addToList, closeList, nameOfList, type WordList } from './word-lists.ts'
import { isBalanced, withNamesEnded } from './written-part.ts'
/**
 * A command line of the shell cut into the simple commands it runs, each with its words and the targets of its output redirects, the way a person reads it:
 * quotes and backslashes are removed from the words (`s""crum` is `scrum`), a command is cut at `;`, `&`, `|`, a newline, a parenthesis, a backtick and
 * `$(`, but not inside quotes, a here-document's body is not read as commands, and a command substitution is a command of its own and leaves `$()` in the word it
 * stood in. It is not a shell: it reads enough to tell what a command starts with, which is all the guard needs, and it never runs anything.
 */
export type SimpleCommand = { readonly words: readonly string[]; /** What follows where a group in a word of the command ends it: the words from the one at `at` on, which the group stands in */ readonly goesOn?: { readonly at: number; readonly read: WordsWithGroups }; /** Whether its last word ends with a `()` that stands for a group in parentheses */ readonly endsInGroup?: true; readonly redirects: readonly string[]; /** The places of the words the shell puts the value of a variable or the output of a command into, in quotes or not */ readonly filled?: readonly number[]; /** Whether its output goes into the next command (`|`) */ readonly isPiped?: true; /** Whether it is one that `xargs` runs with words of its input: what the line does not show of them is not held against it */ readonly isGiven?: true; /** Whether those words stand behind the command although `xargs` is told to put each in the place of a mark: where it takes a mark, it puts none there */ readonly isGivenBehind?: true; /** The files its input is read from (`< file`), and the texts of here-strings */ readonly inputs?: readonly string[]; /** Whether one of those is the text of a here-string (`<<< text`) */ readonly isInputText?: true; /** Whether one of those is the text of a here-string that stands on its standard input */ readonly isStdinText?: true; /** Whether its input is copied from a descriptor (`<&3`), whose file is not among them */ readonly isInputCopied?: true; /** Whether it goes on behind a `)`, with nothing that ends a command between */ readonly isBehindParenthesis?: true; /** The bodies of the here-documents it opens, in order, each up to the line that is its delimiter word as the shell reads it */ readonly heredocs?: readonly string[]; /** The places in `words` of the words the shell goes on to expand into other words when it runs the command: a substitution, a glob or a brace that is not in quotes, or all of an array in quotes (what such a word is, is not in the text) */ readonly expanding?: readonly number[]; /** Which subshells, command substitutions and backticks it runs in, outermost first (the ids are unique in the line); none when it runs at the top. What it changes in its shell, such as the working folder, does not reach the shell around it */ readonly scope?: readonly string[]; /** Whether it is only an argument of a command that runs none of its words (the folder a `cd` names, a file that `stat` is given), read as a command in case the name of that command has another meaning */ readonly isOnlyNamed?: true; /** Whether it was read out of the words of a command that is given text on its input, which it then reads */ readonly isFed?: true; /** Whether that command reads a pipe, which may come along with an input of its own */ readonly isFedByPipe?: true; /** Whether the shell reads its input from elsewhere behind it, by an `exec` in a text that it reads itself (`eval`, `trap`, an alias) */ readonly isInputSet?: true; /** Whether it is the name in front of a `()`, which makes a function of what follows */ readonly definesFunction?: true; /** Set where one command of the shell is read as more than one: `head` is a part that the next one stands behind in the same words (`repeat 2`, `for x`), and `whole` all of the words as one command, in front of the parts */ readonly piece?: 'head' | 'whole'; /** Set on a command that is all words of a list which the reader has cut into more than one, and stands behind those: the variable that takes the words (`x=(…)`) */ readonly fills?: string; /** Run in a process of its own that a tool starts, by the text the tool was given: what it sets is set for that process alone. */ readonly isApart?: string }

const SUBSTITUTION = '$()'
/** `[(r)a]` with nothing in it that the shell would end a word at, or read as a command. */
const INDEX_WITH_FLAGS = /\[\([^()[\]\s;&|<>"'`\\]*\)[^()[\]\s;&|<>"'`\\]*\]/y
/** What stands behind a `$` that the shell puts a value in place of. */
const FILLS = /[\w{@*#?!=~^-]/
/** What may stand behind a word that has ended: a blank, an operator, or nothing. */
const BEHIND_A_WORD = /^[\s;&|()<>]?$/

/** How deep substitutions may stand in one another before the line is no longer read. A line that goes deeper is not read at all and is one command, `TOO_DEEP`. */
export const MOST_DEPTH = 64
/** The longest Bash command a session of the team may run: a longer one is refused before any guard reads it, so that no guard's reading can take longer than the hook has. */
export const MOST_COMMAND_CHARACTERS = 200_000
/** The word of the command that stands for a line nested deeper than `MOST_DEPTH`: no real word has a NUL in it. */
export const TOO_DEEP = '\u0000too-deep'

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

/** Whether nothing at all stands between a `(` and its `)`, from behind the `(`. zsh ends the word there; a blank between them is a part of the word, and the command goes on. */
const isEmptyPair = (source: string, from: number): boolean => {
  const joined = /(?:\\\n)*\)/y
  joined.lastIndex = from
  return joined.test(source)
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
  // The words of the command that are one text in quotes and nothing else, and where the text that started the word being read ends.
  const texts = new Map<number, string>()
  let sole: { readonly end: number; readonly text: string } | null = null
  /** Whether an index of zsh with flags starts here, behind the name of a variable: it is a part of the word. */
  const isIndexWithFlags = (name: string): boolean => {
    INDEX_WITH_FLAGS.lastIndex = reader.index
    return /\$[\p{L}_][\p{L}\p{N}_]*$/u.test(name) && INDEX_WITH_FLAGS.test(source)
  }
  let target: 'word' | 'redirect' | 'input' = 'word'
  // The here-documents opened on the line, whose bodies start on the next one.
  const pending: Heredoc[] = []
  let opened: string[] | null = null

  // The words of the command that had a quote or a backslash in them: `"esac"` is no end of a `case`.
  const quoted = new Set<number>()
  let isWordQuoted = false
  // The words of the command that the shell expands into other words, and whether the word being read is one.
  const expanding = new Set<number>()
  let isWordExpanding = false
  /** The last group of the word being read: what stands in front of it, its text, and where it ends in the word. */
  let grouped = null as { readonly front: string; readonly group: string; readonly end: number } | null
  const filled = new Set<number>()
  let isWordFilled = false
  // The `{` of the word being read that are in no quotes and have no `}` yet: such a `}` is a part of the word to both shells.
  let braces = 0
  // The parentheses opened here and not closed yet, and for each what goes on behind it: null for one that is no group of a word.
  let open = 0
  const cuts: ({ readonly read: WordsWithGroups; readonly from: number } | null)[] = []
  /** The words from the first group on, where what is read goes on behind one. */
  let goingOn: WordsWithGroups | null = null
  // The list whose words are read, in the parentheses that it opened.
  let list = null as WordList | null
  // Whether what is read stands between `[[` and `]]` (a `]]` in a parenthesis of the pattern does not end it), where zsh takes a `#` for a part of a pattern.
  let isInTest = false
  let testOpen = 0
  // Whether the `[[` that is open is a command of its own, and not a word of another one.
  let isTestCommand = false
  // Whether it is one to every shell, so that a parenthesis in it is no group of a word. Behind `time` and another word, or behind a parenthesis that ends, the brackets may be a word of the
  // command that stands there, and in the list of a name (`a=([[)`) they end with the list.
  let isSureTest = false
  // Whether nothing but blanks and words stands between the last `)` and what is read.
  let isBehindParenthesis = false
  // Where the first word of the command stands that is no syntax in front of it, and whether what is read is the head of a loop or a condition that has ended: the next word starts a command.
  let from = -1
  let isHeadEnded = false
  // A command whose words are cut in more than one, whole, and where its first part stands among the commands. The shells do not cut in the same places, so it stands in front of its parts.
  let whole: { readonly at: number; readonly isBehindPipe: boolean; readonly words: string[]; readonly expanding: number[]; readonly filled: number[] } | null = null
  // Whether a pipe stands in front of the command that is being read: what comes through it reaches the body of a loop as well as its head.
  let isBehindPipe = false
  // Whether the command being read is the name of a function (`f ()`): zsh takes no name in front of the `()` too.
  let isDefinition = false
  // Whether what is read goes on behind a `)`, with nothing that ends a command or the head of a loop between: behind the group of a word or a file, a list for a name, or the words of a loop.
  let isPartBehind = false
  /** What was waited for in front of the last `<` or `>`: a word of the command, or the file of a redirection before it. */
  let waited: 'word' | 'redirect' | 'input' = 'word'
  // Whether the file of a redirection is opened to be written and read at once, as the input (`<> file`).
  let isBoth = false
  let isInputText = false, isStdinText = false, isStdinCopied = false
  let isInputCopied = false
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
          isSureTest = isTestCommand && !isBehindParenthesis && ![...(whole?.words ?? []), ...words].slice(0, -1).includes('time')
        }
        isInTest = true
      } else if (word === ']]' && open <= testOpen) {
        isHeadEnded = isInTest && isTestCommand
        isInTest = false
      }
      from = nextFrom
      if (sole?.end === reader.index) texts.set(words.length, sole.text)
      if (isWordExpanding) expanding.add(words.length)
      if (isWordFilled) filled.add(words.length)
      if (list?.open === open) addToList(list, word, { isExpanding: isWordExpanding, isFilled: isWordFilled })
      words.push(word)
    }
    target = 'word'
    isBoth = false
    word = ''
    hasWord = false
    sole = null
    isWordQuoted = false
    isWordExpanding = false
    grouped = null
    isWordFilled = false
    braces = 0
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
  /** Whether `((` may open arithmetic here for one of the shells, and a command may start here: behind a head, and behind a word that may have a name or an option behind it. */
  const mayBeArithmetic = (): boolean => whole !== null || isAtCommand() || words.slice(-2).some((one) => ['coproc', 'function', 'time'].includes(one))
  /** Whether a parenthesis here starts a list that is given to a name (`a=(b c)`). */
  const isList = (): boolean => target === 'word' && !isWordQuoted && /^[A-Za-z_]\w*\+?=$/.test(word) && (isAtCommand() || declares(words))
  /** Whether a parenthesis here opens a group in a word of the command: a choice of names, or a mark that says which files are meant. */
  const opensGroup = (): boolean => target === 'word' && list === null && !isList() && !(isInTest && isSureTest) && !isEmptyPair(source, reader.index + 1) && (hasWord || words.some((one) => !BEFORE_A_COMMAND.has(one))) && (!isHead(words, quoted) || isListOfLoop(words))
  /** Reads the group as a part of its word: the braces that make the same names stand for it, or a star where it says more. What the group itself runs is judged where the command ends at it. */
  const readGroup = (): void => {
    const { length } = reader.out
    const from = reader.index + 1
    reader.index = from
    readCommands(reader, true)
    reader.out.length = length
    const group = source.slice(from, reader.index - 1)
    const front = word
    word = withGroup(front, group, false)
    grouped = { front, group, end: word.length }
    hasWord = true
    isWordExpanding = true
  }
  /** Reads a `#` behind a group, in the same word: zsh repeats the group where nothing stands between the two, and what does may be nothing to it (empty quotes, a joined line, an empty value). */
  const readRepetition = ({ front, group, end }: { readonly front: string; readonly group: string; readonly end: number }): void => {
    reader.index += 1
    // Folders that are repeated name any place, also one further up, which no word says.
    if (/[/$`]/.test(group)) {
      reader.isTooDeep = true
      reader.index = source.length
    }
    seam()
    const start = withGroup(front, group, true)
    word = start + word.slice(end)
    seams = seams.map((at) => (at < end ? at : at - end + start.length))
    grouped = { front, group, end: start.length }
  }
  /** The words of the command for the ones that go on behind a group, and what the command ends with where it is cut there. */
  const goOn = (isCut: boolean): Pick<SimpleCommand, 'goesOn'> => {
    if (goingOn !== null) {
      goingOn.read(words, isCut)
      return {}
    }
    if (!isCut || isHead(words, quoted)) return {}
    goingOn = new WordsWithGroups()
    goingOn.read(words.slice(-1), true)
    return { goesOn: { at: words.length - 1, read: goingOn } }
  }
  /** What a command has besides its words, as it is read so far. */
  const restOf = (isPiped: boolean, marked: { readonly expanding: readonly number[]; readonly filled: readonly number[] }): Omit<SimpleCommand, 'words'> => ({ redirects, ...(isPiped ? { isPiped } : {}), ...(inputs.length === 0 ? {} : { inputs }), ...(isInputText ? { isInputText } : {}), ...(isStdinText && !isStdinCopied ? { isStdinText } : {}), ...(isInputCopied ? { isInputCopied } : {}), ...(opened === null ? {} : { heredocs: opened }), ...(marked.expanding.length === 0 ? {} : { expanding: marked.expanding }), ...(marked.filled.length === 0 ? {} : { filled: marked.filled }), ...(reader.scope.length === 0 ? {} : { scope: reader.scope }) })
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
    const kept = { redirects, inputs, isInputText, isStdinText, isStdinCopied, isInputCopied, opened, isDefinition }
    redirects = []
    inputs = []
    opened = null
    isDefinition = false
    pushCommand(isBehindPipe, 'head')
    isPartBehind = false
    ;({ redirects, inputs, isInputText, isStdinText, isStdinCopied, isInputCopied, opened, isDefinition } = kept)
  }
  const endCommand = (isPiped = false, isCut = false): void => {
    endWord()
    const goesOn = goOn(isCut)
    if (!isCut) goingOn = null
    isBehindParenthesis = false
    if (whole !== null) {
      addToWhole()
      reader.out.splice(whole.at, 0, { words: whole.words, ...restOf(isPiped || whole.isBehindPipe, whole), piece: 'whole' })
    }
    whole = null
    pushCommand(isPiped, undefined, { ...goesOn, ...(isCut ? { endsInGroup: true as const } : {}) })
    isPartBehind = false
  }
  /** Puts the command that is read so far among the commands, and starts the next one. */
  const pushCommand = (isPiped: boolean, piece?: 'head', group: Pick<SimpleCommand, 'goesOn' | 'endsInGroup'> = {}): void => {
    if (nested && hasCase()) {
      reader.isTooDeep = true
      reader.index = source.length
    }
    if (words.length > 0 || redirects.length > 0 || inputs.length > 0 || opened !== null || isDefinition) {
      reader.out.push({ words, ...group, ...restOf(isPiped, { expanding: [...expanding], filled: [...filled] }), ...(isDefinition ? { definesFunction: true as const } : {}), ...(isPartBehind ? { isBehindParenthesis: true as const } : {}), ...(piece === undefined ? {} : { piece }) })
      isBehindPipe = isPiped
    } else if (isPiped && reader.out.length > 0) {
      // The pipe stands behind the end of a group: the last command in it prints into the pipe, too.
      reader.out.push({ ...(reader.out.pop() as SimpleCommand), isPiped })
      isBehindPipe = true
    }
    // Neither a part of a command that the shells cut in more than one place nor the words of a list, which are run later, is a command as it is written.
    if (piece === undefined && list === null) keepQuoted(words, source, texts, quoted)
    texts.clear()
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
    isInputText = false
    isStdinText = isStdinCopied = false
    isInputCopied = false
    target = 'word'
  }
  const substitution = (): void => {
    word += SUBSTITUTION
    hasWord = true
    isWordFilled = true
  }
  /** Moves past blanks and continued lines. */
  const skipBlanks = (): void => {
    while (source[reader.index] === ' ' || source[reader.index] === '\t' || (source[reader.index] === '\\' && source[reader.index + 1] === '\n')) reader.index += source[reader.index] === '\\' ? 2 : 1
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
        // All the words of the parameters or of an array (which takes a `$`), in quotes, are still words of their own, and so can be what `${` gives when a plain name does not follow it (`${@}`, `${!X}`, the flags of zsh).
        if (c === '$' && source[reader.index + 1] === '{' && !/[\w#}]/.test(source[reader.index + 2] ?? '')) isWordExpanding = true
        if ((c === '$' && (source[reader.index + 1] === '@' || source[reader.index + 1] === '*')) || ((c === '@' || c === '*') && word.endsWith('[') && word.includes('$'))) isWordExpanding = true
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

  /** Whether the `}` that is read and the one at the place behind it are a word of their own, which zsh takes for the ends of two groups. */
  const isTwoEnds = (behind: number): boolean => !hasWord && source[behind] === '}' && BEHIND_A_WORD.test(source[skipContinued(source, behind + 1)] ?? '')

  /**
   * A `{` or a `}` in no quotes. bash takes a brace for the syntax of a group where it is a word of its own; zsh where it is joined to one too: `{ls` starts a group, and `ls}` ends one with no
   * `;` in front, as `ls }` does. Where the two differ, the line is read each way.
   */
  const readBrace = (brace: '{' | '}'): void => {
    const behind = skipContinued(source, reader.index + 1)
    const next = source[behind] ?? ''
    if (brace === '{') {
      const isCommandStart = (): boolean => isHeadEnded || endsBefore({ words, from, quoted }, brace, false) || mayBeArithmetic()
      if (!hasWord && target === 'word' && !BEHIND_A_WORD.test(next) && isCommandStart() && isJoinedAsZsh('brace')) {
        word = brace
        hasWord = true
        reader.index += 1
        endWord()
        return
      }
      braces += 1
    } else if (braces > 0) braces -= 1
    else if ((hasWord || words.length > 0) && (BEHIND_A_WORD.test(next) || isTwoEnds(behind)) && isJoinedAsZsh('brace')) endCommand()
    word += brace
    hasWord = true
    reader.index += 1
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
      const text = source.slice(reader.index + 1, close === -1 ? source.length : close)
      const isStart = !hasWord
      seam()
      word += text
      hasWord = true
      reader.index = close === -1 ? source.length : close + 1
      if (isStart && close !== -1) sole = { end: reader.index, text }
    } else if (c === '"') {
      const isStart = !hasWord
      const from = reader.index
      readDouble()
      if (isStart) sole = { end: reader.index, text: givenInDoubleQuotes(source.slice(from + 1, reader.index - 1)) }
    } else if (c === '`') {
      readBacktick()
    } else if (c === '$' && next === '(') {
      readDollarParenthesis()
      hasWord = true
    } else if (c === ')') {
      endCommand()
      if (list?.open === open) {
        closeList(reader.out, list, reader.scope)
        list = null
      }
      isPartBehind = true
      reader.index += 1
      const cut = cuts.pop()
      if (cut != null) {
        cut.read.close(source.slice(cut.from, reader.index - 1), !/^[\s;&|)<>]?$/.test(source[skipContinued(source, reader.index)] ?? ''))
        goingOn = cut.read
      }
      isBehindParenthesis = true
      if (open > 0) {
        open -= 1
        if (open < testOpen) isSureTest = false
        reader.scope = reader.scope.slice(0, -1)
      } else if (nested) return
    } else if (c === '(' && (target !== 'word' || isProcessSubstitution())) {
      // A process substitution, and a group in the file of a redirection (`> f(N)`, `< (a|b)c`), is a part of a word: the commands in it are read as commands of their own, and the words of this command go on behind it.
      // Behind a redirection (`> >(x)`) it is the file of that one, not a word of the command.
      if (!hasWord && isProcessSubstitution()) target = waited
      reader.index += 1
      const outer = reader.scope
      reader.scope = [...outer, `${(reader.count += 1)}s`]
      readCommands(reader, true)
      reader.scope = outer
      word += '()'
      grouped = { front: '', group: '/', end: word.length }
      hasWord = true
      isWordExpanding = true
      // A `#` that follows closely is a comment to one shell and a part of the word (or a glob operator) to another.
      if (source[skipContinued(source, reader.index)] === '#') {
        reader.isTooDeep = true
        reader.index = source.length
      }
    } else if (c === '(' && opensGroup() && isJoinedAsZsh('group')) {
      readGroup()
    } else if (c === '(' || c === ';' || c === '|' || (c === '&' && !isAmpersandRedirect)) {
      const name = c === '(' && list === null ? nameOfList(word) : undefined
      // A parenthesis after a word of a command is a pattern of zsh or a process substitution: the words of the command go on behind it, where they are not read.
      const isBehindGroup = c === '(' && goingOn !== null && target === 'word' && words.length === 0
      let isCut = isBehindGroup && !hasWord
      if (c === '(' && next !== ')' && !isList() && (hasWord || whole !== null || words.some((one) => !BEFORE_A_COMMAND.has(one)))) {
        isCut = !(isInTest && isSureTest)
        word += '()'
        hasWord = true
        isWordExpanding = true
      } else if (c === '(' && list?.open === open) {
        // In front of the others on its line a group is a word of the list too, but no program that the line runs.
        addToList(list, '()', { isExpanding: true, isFilled: false })
      }
      // `a=()` is an empty list, not a function.
      if (c === '(' && (isWordQuoted || !/^[A-Za-z_]\w*\+?=$/.test(word)) && closesAtOnce(source, reader.index + 1)) isDefinition = true
      // Whether the sign goes on with the operator in front of it. A sign that ends a word stands behind that word, whatever its last sign is (`\;`).
      const isInOperator = !hasWord && /[&|;]/.test(source[reader.index - 1] ?? '')
      // A subshell behind a head reads what comes through the pipe in front of the head.
      endCommand((c === '|' && next !== '|' && source[reader.index - 1] !== '|') || (c === '(' && whole !== null && isBehindPipe), isCut)
      if (c === '(') {
        cuts.push(goingOn === null || !isCut ? null : { read: goingOn, from: reader.index + 1 })
        goingOn = null
        open += 1
        reader.scope = [...reader.scope, `${(reader.count += 1)}g`]
        if (name !== undefined) list = { name, open, words: [], expanding: [], filled: [] }
      }
      // zsh reads `&!`, which sends a command to the background and lets go of it, as one operator; bash reads the `!` as the start of the next word. Behind `&`, `|` or `;` neither does.
      if (c === '&' && !isInOperator && next === '!' && isJoinedAsZsh('bang')) reader.index += 1
      reader.index += 1
    } else if (c === '\n') {
      endCommand()
      reader.index += 1
      readHeredocs(reader, pending, nested, readCommands)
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
      const isOfZero = hasWord && /^0+$/.test(word)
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
        if (!operator.isDescriptor) target = 'redirect'; else isStdinCopied ||= isOfZero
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
        const delimiter = readDelimiter(reader)
        // Behind `<<-` the tabs at the start of a line are ignored, and which of them are part of the word is not told alike.
        if (delimiter.isAmbiguous || (isTabbed && delimiter.text?.includes('\t') === true)) {
          reader.isTooDeep = true
          reader.index = source.length
        }
        pending.push({ delimiter: delimiter.text, isQuoted: delimiter.isQuoted, isTabbed, sink: opened })
      } else if (source[second] === '&') {
        const operator = redirectOperator(source, second)
        reader.index = operator === null ? source.length : operator.end
        if (isOfInput) isInputCopied = true
        if (operator === null) reader.isTooDeep = true
        else if (!operator.isDescriptor) target = 'input'
      } else {
        reader.index = source[second] === '<' ? second + 2 : reader.index + 1
        target = 'input'
        isBoth = isOfInput && source[second] === '>'
        if (source[second] === '<') { isInputText = true; isStdinText ||= isOfInput }
      }
    } else if (c === '{' || c === '}') {
      readBrace(c)
    } else if (c === '#' && grouped !== null && !word.endsWith('$')) {
      readRepetition(grouped)
    } else {
      word += c
      hasWord = true
      reader.index += 1
    }
  }
  endCommand()
}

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
