import type { Language } from './opens-otherwise.ts'

/**
 * Code read sign by sign as its language reads it, so that a quote is told from one that starts no text: a quote in a comment, in a pattern, in the name of a variable. Whatever cannot
 * be told gives no answer at all, and the one who asks takes the code for more than reading.
 */

/** `bare`: the code with its texts and patterns emptied (the code inside a text is kept) and without its comments. `plain`: the same with its texts as they are written. */
export type ReadCode = { readonly bare: string; readonly plain: string }

/** What stands in front of a place: a value, something that wants a value behind it, or what can be either. */
type Before = 'value' | 'operator' | 'either'
/** An open bracket: what it is behind, and what its end counts as. */
type Bracket = { readonly close: string; readonly after: Before }

/** The deepest that code stands in a text in code. */
const MOST_DEEP = 20

/** Text that the reader does not read: other ways to write a text, code that is no code, and signs that end a line in one language only. */
const UNCLEAR: Readonly<Record<Language, RegExp>> = {
  python: /\r(?!\n)|\0/y,
  node: /\r(?!\n)|[\0\u2028\u2029`]|<!--|-->/y,
  php: /\r(?!\n)|[\0`]|\?>|<<<|<\?|#\[/y,
  ruby: /\r(?!\n)|[\0`]|<<[~-]?["'\w]|\?["'#/%\\]|(?<![^\n])(?:=[a-z]|__END__)/y,
  perl: /\r(?!\n)|[\0`]|<<~?["'A-Za-z_]|(?<=\w)'|(?<![^\n])=[A-Za-z]|\$\s|(?<![\w$@%&])(?:__END__|__DATA__|format)\b/y,
  R: /\r(?!\n)|[\0`]|[rR]["']|%[^%\n]*["'#][^%\n]*%/y,
}
/** A comment ends with its line, or at a sign that may end a line: what stands there is looked at as code. In php the end of the code ends it too. */
const TO_THE_END = /#[^\n\r]*/y
const COMMENT: Readonly<Record<Language, RegExp>> = {
  python: TO_THE_END,
  node: /(?:\/\/|(?<![^])#!)[^\n\r\u2028\u2029]*|\/\*[^]*?\*\//y,
  php: /(?:#|\/\/)(?:(?!\?>)[^\n\r])*|\/\*[^]*?\*\//y,
  ruby: TO_THE_END,
  perl: TO_THE_END,
  R: TO_THE_END,
}

const SPACE = /\s+/y
const NAME = /(?:[\p{L}_]|::(?=\w))(?:[\p{L}\p{N}_]|::(?=\w))*/uy
/** A number may end in its dot (`3.`), so that a slash behind it divides. */
const NUMBER = /\d\w*(?:\.\w*)?/y
/** The variables of the languages that mark them, those named by a sign too: `$"`, `$/`. */
const VARIABLE: Partial<Record<Language, RegExp>> = { node: /\$[\w$]*/y, php: /\$\w+/y, ruby: /\$(?:\w+|[^\w\s])/y, perl: /\$#?\$*(?:(?:::|\w)+|(?=\{))|\$[^\w\s{]/y }
/** The letters in front of a text of python. */
const PREFIX = /[rbfutRBFUT]{1,2}(?=["'])/y
const PLAIN_TEXT = /'(?:[^'\\]|\\[^])*'|"(?:[^"\\]|\\[^])*"/y
const LINE_TEXT = /'(?:[^'\\\n]|\\[^])*'|"(?:[^"\\\n]|\\[^])*"/y
const BLOCK_TEXT = /'''(?:[^\\]|\\[^])*?'''|"""(?:[^\\]|\\[^])*?"""/y

/** A pattern ends at the next slash; in node one in a set is a part of it. */
const PATTERN = /\/(?:[^/\\]|\\[^])*\/\w*/y
const NODE_PATTERN = /\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/\w*/y
/** Code in a pattern of perl. */
const RUNS_IN_PATTERN = /\(\?\??\{/

const words = (list: string): ReadonlySet<string> => new Set(list.split(' '))
/** The words behind which a value starts. */
const WANTS_VALUE: Partial<Record<Language, ReadonlySet<string>>> = {
  node: words('return typeof case in do else void delete new instanceof throw default extends'),
  ruby: words('if unless while until and or not when in return then do else elsif case'),
  perl: words('split grep map join push unshift if elsif unless while until and or not xor return x lt gt le ge eq ne cmp print'),
}
/** The words of node that are a name in some places. */
const NODE_EITHER = words('of yield await')
/** What takes a condition in parentheses, behind which a statement starts. */
const NODE_CONDITIONS = words('if while for with')
/** The words of perl that start a text or a pattern, with any sign around it. */
const PERL_QUOTES = words('q qq qw qx qr m s y tr')

const CLOSES: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' }

class Unread extends Error {}

/** Reads one piece of code: the whole of it, or what stands in a text up to the bracket that ends it. */
class CodeReader {
  private readonly bare: string[] = []
  private readonly plain: string[] = []
  private readonly open: Bracket[] = []
  private before: Before = 'operator'
  private word = ''
  private isSpaced = false
  /** Whether a line ended since the last sign, which may end a statement too. */
  private isBroken = false
  private readonly code: string
  private readonly language: Language
  private readonly depth: number
  at: number

  constructor(code: string, language: Language, at = 0, depth = 0) {
    if (depth > MOST_DEEP) throw new Unread()
    this.code = code
    this.language = language
    this.at = at
    this.depth = depth
  }

  /** Reads up to the end of the code, or up to the sign that ends the code in a text: that sign is not read. */
  read(until = ''): ReadCode {
    const isEnd = (): boolean => this.open.length === 0 && (this.code[this.at] === until || (this.language === 'python' && until === '}' && /[:!](?!=)/y.test(this.code.slice(this.at, this.at + 2))))
    while (this.at < this.code.length && !(until !== '' && isEnd())) this.next()
    if (until !== '' && this.at >= this.code.length) throw new Unread()
    return { bare: this.bare.join(''), plain: this.plain.join('') }
  }

  /** What the pattern finds where the reader stands. */
  private find(pattern: RegExp | undefined, from = this.at): string | undefined {
    if (pattern === undefined) return undefined
    pattern.lastIndex = from
    return pattern.exec(this.code)?.[0]
  }

  private put(bare: string, plain: string, length: number, before: Before, word = ''): void {
    this.bare.push(bare)
    this.plain.push(plain)
    this.at += length
    this.before = before
    this.word = word
    this.isSpaced = false
    this.isBroken = false
  }

  private next(): void {
    if (this.find(UNCLEAR[this.language]) !== undefined) throw new Unread()
    const space = this.find(SPACE)
    const comment = space === undefined ? this.find(COMMENT[this.language]) : undefined
    if (space !== undefined || comment !== undefined) {
      const isBroken = this.isBroken || /[\n\r\u2028\u2029]/.test(space ?? comment ?? '')
      this.put(space ?? ' ', space ?? ' ', (space ?? comment ?? '').length, this.before, this.word)
      this.isSpaced = true
      this.isBroken = isBroken
      return
    }
    if (this.readText()) return
    const variable = this.find(VARIABLE[this.language])
    if (variable !== undefined) return this.put(variable, variable, variable.length, 'value', '$')
    const name = this.find(NAME)
    if (name !== undefined) return this.readName(name)
    const number = this.find(NUMBER)
    if (number !== undefined) {
      // In these a word may stand right behind a number, one that starts a text too.
      if ((this.language === 'perl' || this.language === 'ruby') && !/^(?:0[xob][\da-f_]+|[\d_.]+(?:e\d+)?)$/i.test(number)) throw new Unread()
      return this.put(number, number, number.length, 'value')
    }
    this.readSign(this.code[this.at] as string)
  }

  private readName(name: string): void {
    const isMember = /(?:\.|->)\s*$/.test(this.plain.slice(-3).join(''))
    if (this.language === 'perl' && PERL_QUOTES.has(name) && !isMember && !/[$@%&]$/.test(this.plain.at(-1) ?? '')) {
      const isKey = /^\s*=>/.test(this.code.slice(this.at + name.length, this.at + name.length + 20)) || (this.plain.at(-1) === '{' && this.code[this.at + name.length] === '}')
      if (!isKey) throw new Unread()
    }
    const wantsValue = !isMember && WANTS_VALUE[this.language]?.has(name) === true
    // In perl and ruby a name may be a call that takes what is behind it.
    const isValue = this.language !== 'perl' && this.language !== 'ruby' && !(this.language === 'node' && !isMember && NODE_EITHER.has(name))
    this.put(name, name, name.length, wantsValue ? 'operator' : isValue ? 'value' : 'either', isMember ? `.${name}` : name)
  }

  /** Reads a text, when one starts here. */
  private readText(): boolean {
    const prefix = this.language === 'python' ? (this.find(PREFIX) ?? '') : ''
    const from = this.at + prefix.length
    const sign = this.code[from]
    if (sign !== '"' && sign !== "'") return false
    if (this.language === 'python' && /[ft]/i.test(prefix)) this.readFormatted(prefix, from)
    else if (sign === '"' && (this.language === 'ruby' || this.language === 'php')) this.readWithCode(from)
    else {
      const text = (this.language === 'python' ? this.find(BLOCK_TEXT, from) : undefined) ?? this.find(this.language === 'python' || this.language === 'node' ? LINE_TEXT : PLAIN_TEXT, from)
      if (text === undefined) throw new Unread()
      const bare = this.language === 'perl' && sign === '"' ? `"${this.codeInPerl(text.slice(1, -1))}"` : '""'
      this.put(bare, text, prefix.length + text.length, 'value')
    }
    return true
  }

  /** The code in braces that starts at `from`, and where it ends. */
  private inner(from: number, until: string, code = this.code): { readonly bare: string; readonly end: number } {
    const reader = new CodeReader(code, this.language, from, this.depth + 1)
    const { bare } = reader.read(until)
    return { bare, end: reader.at }
  }

  /** A text of ruby (`#{x}`) or php (`{$x}`, `${x}`) with code in it, which may hold quotes of its own. */
  private readWithCode(from: number): void {
    const opens = this.language === 'ruby' ? /#\{/y : /\{(?=\$)|\$\{/y
    const parts: string[] = []
    let at = from + 1
    while (this.code[at] !== '"') {
      if (at >= this.code.length) throw new Unread()
      const start = this.find(opens, at)
      if (start === undefined) at += this.code[at] === '\\' ? 2 : 1
      else {
        const { bare, end } = this.inner(at + start.length, '}')
        parts.push(`${start}${bare}}`)
        at = end + 1
      }
    }
    const text = this.code.slice(from, at + 1)
    this.put(`"${parts.join(' ')}"`, text, text.length, 'value')
  }

  /** A text of python with code in braces. */
  private readFormatted(prefix: string, from: number): void {
    const quote = this.find(/"""|'''|["']/y, from) as string
    const parts: string[] = []
    let at = from + quote.length
    while (!this.code.startsWith(quote, at)) {
      const plain = this.find(/\{\{|\}\}|\\N\{[^{}"'\n]*\}|\\[^{}]|[^{\\]|\\(?=[{}])/y, at)
      if (plain === undefined && this.code[at] !== '{') throw new Unread()
      if ((plain === '\n' && quote.length === 1) || (plain?.startsWith('\\N') === true && /r/i.test(prefix) && plain !== '\\N')) throw new Unread()
      if (plain === undefined) {
        const { bare, end } = this.readField(at + 1)
        parts.push(`{${bare}}`)
        at = end + 1
      } else at += plain.length
    }
    const length = at + quote.length - this.at
    this.put(`"${parts.join(' ')}"`, this.code.slice(from, this.at + length), length, 'value')
  }

  /** The code of one field of a formatted text, and how it is to be shown, which may have fields of its own. */
  private readField(from: number): { readonly bare: string; readonly end: number } {
    const { bare, end } = this.inner(from, '}')
    const parts = [bare]
    let at = end
    while (this.code[at] !== '}') {
      const plain = this.find(/[^{}"'\\\n]/y, at)
      if (plain !== undefined) at += 1
      else if (this.code[at] === '{') {
        const field = this.inner(at + 1, '}')
        parts.push(field.bare)
        at = field.end + 1
      } else throw new Unread()
    }
    return { bare: parts.join(' '), end: at }
  }

  /** The code in a text or a pattern of perl: what stands in the braces and the brackets behind the sign of a variable. */
  private codeInPerl(text: string): string {
    const parts: string[] = []
    const start = /\\[^]|[$@]+(?:(?:::|\w)+|(?=\{))/g
    for (let found = start.exec(text); found !== null; found = start.exec(text)) {
      if (found[0].startsWith('\\')) continue
      parts.push(found[0])
      for (let open = /^(?:->)?([[{])/.exec(text.slice(start.lastIndex, start.lastIndex + 3)); open !== null; open = /^(?:->)?([[{])/.exec(text.slice(start.lastIndex, start.lastIndex + 3))) {
        const close = CLOSES[open[1] as string] as string
        const { bare, end } = this.inner(start.lastIndex + open[0].length, close, text)
        parts.push(`${open[0]}${bare}${close}`)
        start.lastIndex = end + 1
      }
      parts.push(' ')
    }
    return parts.join('').trim()
  }

  private readSign(sign: string): void {
    if (sign === '/') return this.readSlash()
    if (this.language === 'ruby' && sign === '%' && this.startsHere(sign) !== 'operator') throw new Unread()
    if (sign === '<' && this.before !== 'value') this.checkAngle()
    if (this.language === 'perl' && sign === '?' && this.before === 'operator') throw new Unread()
    const close = CLOSES[sign]
    if (close !== undefined) {
      const isKeyOf = this.before === 'value' || /->\s*$/.test(this.plain.slice(-2).join(''))
      const after: Before = sign === '{' ? (isKeyOf && this.word !== ')' ? 'value' : this.language === 'ruby' ? 'value' : 'either') : sign === '(' && this.language === 'node' && NODE_CONDITIONS.has(this.word) ? 'operator' : 'value'
      this.open.push({ close, after })
      return this.put(sign, sign, 1, 'operator')
    }
    if (sign === ')' || sign === ']' || sign === '}') {
      // A bracket too many says nothing of where a text ends: the shell may have put a value in place of what opened it.
      const after = this.open.at(-1)?.close === sign ? this.open.pop()?.after : undefined
      return this.put(sign, sign, 1, after ?? 'either', sign)
    }
    const isStep = (sign === '+' || sign === '-') && this.plain.at(-1) === sign
    this.put(sign, sign, 1, isStep ? 'either' : 'operator')
  }

  /** What a sign does that starts a text where a value may start, and is an operator behind one. */
  private startsHere(sign: string): 'text' | 'operator' | 'either' {
    if (this.isBroken && this.before !== 'operator' && (this.language === 'node' || this.language === 'ruby')) return 'either'
    if (this.before !== 'either') return this.before === 'value' ? 'operator' : 'text'
    if (this.language !== 'ruby' || this.word === '') return 'either'
    // Behind a name of ruby: with a space in front and none behind, it starts the argument of a call.
    const isArgument = this.isSpaced && !/\s/.test(this.code[this.at + sign.length] ?? ' ')
    return !isArgument ? 'operator' : this.word.startsWith('.') ? 'text' : 'either'
  }

  private readSlash(): void {
    const hasPatterns = this.language === 'node' || this.language === 'perl' || this.language === 'ruby'
    const starts = hasPatterns ? this.startsHere('/') : 'operator'
    if (starts === 'either') {
      const rest = this.code.slice(this.at + 1)
      // A pattern needs a second slash, in node on the same line.
      if ((this.language === 'node' ? (rest.split('\n', 1)[0] as string) : rest).includes('/')) throw new Unread()
    }
    // A pattern that never ends is none.
    const pattern = starts === 'text' ? this.find(this.language === 'node' ? NODE_PATTERN : PATTERN) : undefined
    if (pattern === undefined) {
      const divides = this.language === 'perl' && this.code[this.at + 1] === '/' ? '//' : '/'
      return this.put(divides, divides, divides.length, 'operator')
    }
    if ((this.language === 'ruby' && pattern.includes('#{')) || (this.language === 'perl' && RUNS_IN_PATTERN.test(pattern))) throw new Unread()
    this.put(this.language === 'perl' ? `"${this.codeInPerl(pattern)}"` : '""', '""', pattern.length, 'value')
  }

  /** Stops at markup in the code of node, and at a list of files of perl: both hold text without quotes around it. */
  private checkAngle(): void {
    if (this.language === 'node' && this.find(/<[A-Za-z>]/y) !== undefined) throw new Unread()
    if (this.language === 'perl' && this.find(/<(?:\$?\w*>|<>>|[=\s<])/y) === undefined) throw new Unread()
  }
}

/** The code of a program without its texts and comments, or null where they cannot be told apart. */
export function readCode(written: string, language: Language): ReadCode | null {
  const code = language === 'php' ? written.replace(/^\s*<\?(?:php\b|=)/, '') : written
  try {
    return new CodeReader(code, language).read()
  } catch (error) {
    if (error instanceof Unread) return null
    throw error
  }
}
