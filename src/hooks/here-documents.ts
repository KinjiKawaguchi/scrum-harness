import { backtickEnd, Reader, unescaped } from './line-reader.ts'
import { behindParenthesis, runsCommands, skipContinued } from './shell-unclear.ts'

/** The here-documents of a shell line: the word that ends one, its body, and the commands that the body runs. */

/** A here-document opened on a line, whose body starts on the next one: the delimiter (null when no line can be it), whether tabs in front of its line are ignored, and where the body goes. */
export interface Heredoc {
  readonly delimiter: string | null
  readonly isQuoted: boolean
  readonly isTabbed: boolean
  readonly sink: string[]
}

/** Reads commands until the end, or until the `)` that closes a substitution when `nested`: the reader of `shell-words.ts`, which the body of a here-document goes back to. */
export type ReadCommands = (reader: Reader, nested: boolean) => void

/** The word after `<<` as the shell takes it for a delimiter: quotes and backslashes taken off, and a continued line joined. It is null when it has a newline in it, which no line is. */
export function readDelimiter(reader: Reader): { readonly text: string | null; readonly isQuoted: boolean; readonly isAmbiguous: boolean } {
  const { source } = reader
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
function readExpansions(reader: Reader, body: string, readCommands: ReadCommands): void {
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

/** Where a body stands in the text it was read from. */
type Place = { readonly text: string; readonly from: number; readonly to: number }

/** The places of the bodies, by the list that holds the bodies of one command. */
const PLACES = new WeakMap<readonly string[], readonly Place[]>()

/** The places in `text`, from and to, of those of the bodies that were read from it, each with the line that ends it. */
export const bodyPlaces = (bodies: readonly string[], text: string): readonly (readonly [number, number])[] =>
  (PLACES.get(bodies) ?? []).filter((place) => place.text === text).map(({ from, to }) => [from, to] as const)

/** Reads the bodies of the here-documents opened on the line that ended: each to the line that is its delimiter (or to the end when none is). */
export function readHeredocs(reader: Reader, pending: Heredoc[], nested: boolean, readCommands: ReadCommands): void {
  const { source } = reader
  for (const { delimiter, isQuoted, isTabbed, sink } of pending.splice(0)) {
    const body: string[] = []
    let isEnded = false
    let isUnclear = false
    const from = reader.index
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
    PLACES.set(sink, [...(PLACES.get(sink) ?? []), { text: source, from, to: reader.index }])
    // The bash of macOS (3.2) ends the substitution at a parenthesis in the body and goes on behind it, so what stands there is judged as commands too.
    const behind = nested ? behindParenthesis(body.join('\n')) : null
    if (behind !== null) {
      const older = new Reader(behind)
      older.depth = reader.depth
      readCommands(older, false)
      reader.out.push(...older.out)
    }
    // The body of a here-document whose delimiter is not quoted is expanded: what it substitutes runs.
    if (!isQuoted) readExpansions(reader, body.join('\n'), readCommands)
  }
}
