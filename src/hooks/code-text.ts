/**
 * The text of a line that the shell reads as code. What it reads as text is left out: a comment, what stands in single quotes, the body of a here-document whose end mark is quoted, and
 * the text inside double quotes (or in the body of a here-document whose end mark is not quoted). A command substitution (`$(…)`, backquotes) inside them stays, since it runs.
 *
 * Wherever the line cannot be told apart, the text stays: a quote that is not closed leaves the rest as it is.
 */
export function codeOutsideQuotes(source: string): string {
  return new Reader(source).code()
}

interface PendingHeredoc {
  readonly mark: string
  readonly isLiteral: boolean
  readonly isIndented: boolean
}

/** The end of what a `$(` opens, or -1: its parentheses are counted, and a quote or a comment inside it is stepped over. */
function endOfSubstitution(text: string, from: number): number {
  let depth = 1
  for (let at = from; at < text.length; at += 1) {
    const char = text[at]
    if (char === '\\') at += 1
    else if (char === "'") {
      const close = text.indexOf("'", at + 1)
      if (close === -1) return -1
      at = close
    } else if (char === '"') {
      const close = endOfDoubleQuotes(text, at + 1)
      if (close === -1) return -1
      at = close
    } else if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return at
    }
  }
  return -1
}

/** The place of the `"` that closes double quotes opened before `from`, or -1. */
function endOfDoubleQuotes(text: string, from: number): number {
  for (let at = from; at < text.length; at += 1) {
    const char = text[at]
    if (char === '\\') at += 1
    else if (char === '"') return at
    else if (char === '`') {
      const close = endOfBackquotes(text, at + 1)
      if (close === -1) return -1
      at = close
    } else if (char === '$' && text[at + 1] === '(') {
      const close = endOfSubstitution(text, at + 2)
      if (close === -1) return -1
      at = close
    }
  }
  return -1
}

/** The place of the backquote that closes backquotes opened before `from`, or -1. */
function endOfBackquotes(text: string, from: number): number {
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === '\\') at += 1
    else if (text[at] === '`') return at
  }
  return -1
}

/** What runs in text that the shell expands but does not read as code (double quotes, the body of a here-document): its command substitutions, as code. */
function substitutionsIn(text: string): string {
  let found = ''
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]
    if (char === '\\') at += 1
    else if (char === '`') {
      const close = endOfBackquotes(text, at + 1)
      if (close === -1) return `${found} ${text.slice(at + 1)}`
      found += ` ${codeOutsideQuotes(text.slice(at + 1, close))} `
      at = close
    } else if (char === '$' && text[at + 1] === '(') {
      const close = endOfSubstitution(text, at + 2)
      if (close === -1) return `${found} ${text.slice(at + 2)}`
      found += ` ${codeOutsideQuotes(text.slice(at + 2, close))} `
      at = close
    }
  }
  return found
}

class Reader {
  private readonly text: string
  private at = 0
  private out = ''
  private pending: PendingHeredoc[] = []

  constructor(text: string) {
    this.text = text
  }

  code(): string {
    while (this.at < this.text.length) this.step()
    return this.out
  }

  private step(): void {
    const char = this.text[this.at] as string
    if (char === '\\') return this.take(2)
    if (char === "'") return this.singleQuoted(this.at + 1)
    if (char === '$' && this.text[this.at + 1] === "'") return this.ansiQuoted()
    if (char === '"') return this.doubleQuoted()
    if (char === '#' && this.isWordStart()) return this.comment()
    if (char === '<' && this.text[this.at + 1] === '<' && this.text[this.at + 2] !== '<' && this.text[this.at + 2] !== '(') return this.heredocMark()
    if (char === '\n' && this.pending.length > 0) return this.heredocBodies()
    this.take(1)
  }

  private take(count: number): void {
    this.out += this.text.slice(this.at, this.at + count)
    this.at += count
  }

  private isWordStart(): boolean {
    const before = this.text[this.at - 1]
    return before === undefined || /[\s;&|()<>]/.test(before)
  }

  private skipTo(end: number): void {
    this.out += ' '
    this.at = end + 1
  }

  private singleQuoted(from: number): void {
    const close = this.text.indexOf("'", from)
    if (close === -1) return this.take(1)
    this.skipTo(close)
  }

  private ansiQuoted(): void {
    for (let at = this.at + 2; at < this.text.length; at += 1) {
      if (this.text[at] === '\\') at += 1
      else if (this.text[at] === "'") return this.skipTo(at)
    }
    this.take(2)
  }

  private doubleQuoted(): void {
    const close = endOfDoubleQuotes(this.text, this.at + 1)
    if (close === -1) return this.take(1)
    this.out += ` ${substitutionsIn(this.text.slice(this.at + 1, close))} `
    this.at = close + 1
  }

  private comment(): void {
    const end = this.text.indexOf('\n', this.at)
    this.at = end === -1 ? this.text.length : end
  }

  /** `<<MARK`, `<<-MARK`, `<<'MARK'`, `<<"MARK"` and `<<\MARK`: the body follows at the next line. */
  private heredocMark(): void {
    const found = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()'"\\]+))/.exec(this.text.slice(this.at))
    if (found === null) return this.take(2)
    const literal = found[2] ?? found[3]
    const isQuoted = literal !== undefined || found[0].includes('\\')
    this.pending.push({ mark: literal ?? found[4] ?? '', isLiteral: isQuoted, isIndented: found[1] === '-' })
    this.take(found[0].length)
  }

  private heredocBodies(): void {
    this.take(1)
    for (const heredoc of this.pending) {
      const lines: string[] = []
      for (;;) {
        const end = this.text.indexOf('\n', this.at)
        const line = this.text.slice(this.at, end === -1 ? this.text.length : end)
        const isEnd = (heredoc.isIndented ? line.replace(/^\t+/, '') : line) === heredoc.mark
        this.at = end === -1 ? this.text.length : end + 1
        if (isEnd || end === -1) break
        lines.push(line)
      }
      this.out += heredoc.isLiteral ? ' \n' : ` ${substitutionsIn(lines.join('\n'))} \n`
    }
    this.pending = []
  }
}
