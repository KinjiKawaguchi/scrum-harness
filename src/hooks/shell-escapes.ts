import { OutOfTime } from './judging-time.ts'

/**
 * The text that a shell makes of the escapes in `$'…'`, and the readings of a line. bash and zsh do not make the same of every escape, nor of `$"…"`, and a line can hand another one to
 * the other shell. So a line is read as bash reads it, and once more as zsh does wherever that gives another text, for each line in a line on its own.
 */

/**
 * How a line is read: as bash or as zsh. In zsh a NUL in a word is a sign like any other to the shell itself (`zsh`), and the end of the word to a program that is given it (`zsh, cut`). A line for
 * another shell (`sh -c`) may be read by one that knows no `$'…'` (`dash`): it is a dollar and a text in single quotes there, which a quote behind a backslash ends.
 */
type Shell = 'bash' | 'zsh' | 'zsh, cut' | 'dash'

const NUL = '\u0000'
/** The escapes that are one sign to both shells. */
const SIGNS: ReadonlyMap<string, string> = new Map([['a', '\u0007'], ['b', '\b'], ['e', '\u001b'], ['E', '\u001b'], ['f', '\f'], ['n', '\n'], ['r', '\r'], ['t', '\t'], ['v', '\v'], ['\\', '\\'], ["'", "'"], ['"', '"'], ['?', '?']])
const OCTAL = /[0-7]{1,3}/y
const HEX = /x([\dA-Fa-f]{0,2})/y
/** In zsh blanks and a plus or a minus are read as a part of the two signs of the number. */
const HEX_WITH_SIGN = /x(?=[ \t\n+-])(?:[ \t\n][ \t\n+-]|[ \t\n]?([+-]?)([\dA-Fa-f]?))/y
const HEX_IN_BRACES = /x\{([\dA-Fa-f]*)\}?/y
const UNICODE = /u([\dA-Fa-f]{0,4})|U([\dA-Fa-f]{0,8})/y
/** In zsh `\C-x` is a control sign and `\M-x` a byte with its highest bit set: they stand in front of a sign or of another escape, one or more of them. */
const CHANGES = /[CM]-?(?:\\[CM]-?)*/y

/** A byte: from 128 on it is a part of a sign, kept as half of a pair that no text has, until the bytes next to it are known (`settled`). */
const byte = (code: number): string => String.fromCharCode((code & 0xff) < 0x80 ? code & 0xff : 0xdc00 + (code & 0xff))
const sign = (code: number): string => (code > 0x10ffff || (code >= 0xd800 && code < 0xe000) ? '\ufffd' : String.fromCodePoint(code))

/** What the escape behind a backslash at `from` stands for, and where the text goes on. */
function escapeAt(text: string, from: number, isZsh: boolean): { readonly made: string; readonly end: number } {
  const found = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = from
    return pattern.exec(text)
  }
  const letter = text[from] ?? ''
  const one = SIGNS.get(letter)
  if (one !== undefined) return { made: one, end: from + 1 }
  const octal = found(OCTAL)
  if (octal !== null) return { made: byte(Number.parseInt(octal[0], 8)), end: from + octal[0].length }
  const inBraces = isZsh ? null : found(HEX_IN_BRACES)
  if (inBraces !== null) return { made: byte(Number.parseInt((inBraces[1] as string).slice(-2) || '0', 16)), end: from + inBraces[0].length }
  const signed = isZsh ? found(HEX_WITH_SIGN) : null
  if (signed !== null) return { made: byte(Number.parseInt(`${signed[1] ?? ''}${signed[2] || '0'}`, 16)), end: from + signed[0].length }
  // An escape without a number is a NUL to zsh, and stays as it is written in bash.
  const number = found(HEX) ?? found(UNICODE)
  const digits = number === null ? '' : number[1] ?? number[2] ?? ''
  if (number !== null && (isZsh || digits !== '')) return { made: (letter === 'x' ? byte : sign)(Number.parseInt(digits || '0', 16)), end: from + number[0].length }
  if (!isZsh && letter === 'c' && from + 1 < text.length) return { made: byte((text.codePointAt(from + 1) as number) & 0x1f), end: from + (text.startsWith('\\\\', from + 1) ? 3 : 2) }
  const changes = isZsh ? found(CHANGES) : null
  if (changes !== null) {
    const next = from + changes[0].length
    const { made, end } = text[next] === '\\' ? escapeAt(text, next + 1, true) : { made: text.slice(next, next + 1), end: next + 1 }
    const plain = made.codePointAt(0) ?? 0
    const code = !changes[0].includes('C') ? plain : plain === 0x3f ? 0x7f : plain & 0x9f
    return { made: byte(changes[0].includes('M') ? code | 0x80 : code), end }
  }
  return { made: `${isZsh ? '' : '\\'}${letter}`, end: from + 1 }
}

/** The text with each escape taken out. */
function withoutEscapes(text: string, isZsh: boolean): string {
  let made = ''
  let index = 0
  while (index < text.length) {
    const next = text.indexOf('\\', index)
    made += text.slice(index, next === -1 ? text.length : next)
    if (next === -1) break
    const escape = escapeAt(text, next + 1, isZsh)
    made += escape.made
    index = escape.end
  }
  return made
}

/**
 * One reading of a line: the shell that reads it and each line in it, by how deep it stands (bash where none is said), whether every backslash between double quotes is taken out, and which
 * signs that are joined to a word are syntax at which depths, as zsh takes them.
 */
type Reading = { readonly shells: ReadonlyMap<number, Shell>; readonly isEachBackslashOut: boolean; readonly joined: ReadonlySet<string> }
const FIRST: Reading = { shells: new Map(), isEachBackslashOut: false, joined: new Set() }
/** The most readings of one line: a line that needs more is not judged. */
const MOST_READINGS = 24

let reading: Reading = FIRST
/** What the reading at hand found a need for: the other shells, by how deep the line stands, and the backslashes taken out. */
let needed: ReadonlyMap<string, () => Reading> = new Map()
/** How deep the line stands that is being read: 0 for the line itself. */
let level = 0

/** Says how deep the line stands that is read next. */
export function readNextAt(depth: number): void {
  level = depth
}

/** Asks for one more reading, made of the one at hand. */
function need(name: string, made: (from: Reading) => Reading): void {
  const from = reading
  if (!needed.has(name)) needed = new Map([...needed, [name, () => made(from)]])
}

/** The shell that the line is read as, with the others to be asked for where none is chosen yet. */
function shellOr(different: readonly Shell[]): Shell {
  const chosen = reading.shells.get(level)
  const at = level
  if (chosen === undefined) for (const shell of different) need(`${at} ${shell}`, (from) => ({ ...from, shells: new Map([...from.shells, [at, shell] as const]) }))
  return chosen ?? 'bash'
}

/**
 * Whether the sign that is read, which is joined to a word, is read as zsh does (a brace as the end or the start of a group, the `!` of `&!` as a part of the operator, a group in parentheses as
 * a part of the word) and not as bash does (a part of the word; a parenthesis as the end of the command). Where it is not, one more reading is asked for. It is a reading of its own beside
 * those of the shells and of the other signs, so that each of theirs is still made.
 */
export function isJoinedAsZsh(sign: 'brace' | 'bang' | 'group'): boolean {
  const asked = `${level} ${sign}`
  if (reading.joined.has(asked)) return true
  need(asked, (from) => ({ ...from, joined: new Set([...from.joined, asked]) }))
  return false
}

/** The text of `$'…'`. In bash a NUL ends it. */
function textOfAnsi(text: string): string {
  const inBash = withoutEscapes(text, false).split(NUL)[0] as string
  const inZsh = withoutEscapes(text, true)
  const shell = shellOr([...(inZsh === inBash ? [] : ['zsh' as const]), ...(inZsh.includes(NUL) ? ['zsh, cut' as const] : [])])
  return shell === 'zsh' ? inZsh.replaceAll(NUL, '\u0001') : shell === 'zsh, cut' ? inZsh : inBash
}

/** The text of `$'…'` from behind its first quote, and where the line goes on. */
export function ansiQuoted(source: string, from: number): { readonly text: string; readonly end: number } {
  let close = from
  while (close < source.length && source[close] !== "'") close += source[close] === '\\' ? 2 : 1
  const text = source.slice(from, close)
  if (level > 0 && text.includes("\\'") && shellOr(['dash']) === 'dash') {
    const first = source.indexOf("'", from)
    return { text: `$${source.slice(from, first)}`, end: first + 1 }
  }
  return { text: textOfAnsi(text), end: Math.min(close + 1, source.length) }
}

/** What the dollar of `$"…"` leaves in the word: nothing in bash, which looks for a translation of the text, and itself in zsh. */
export const dollarOfQuote = (): string => (shellOr(['zsh']) === 'bash' ? '' : '$')

/** Whether this is the reading with every backslash between double quotes taken out, for a check of what a program is given as written. */
export const isWithoutBackslashes = (): boolean => reading.isEachBackslashOut

/** A backslash between double quotes that the shell leaves there: whether it is in the text at this reading. */
export function isBackslashKept(): boolean {
  if (!reading.isEachBackslashOut) need('backslashes', (from) => ({ ...from, isEachBackslashOut: true }))
  return !reading.isEachBackslashOut
}

/** A word at its end: the bytes in it that make a sign together are that sign, and nothing stands behind a NUL (behind the end of the braces it is in, where it is in some). */
export function settled(word: string): string {
  const whole = /[\udc80-\udcff]/.test(word) ? word.replace(/[\udc80-\udcff]+/gu, (bytes) => Buffer.from([...bytes].map((one) => one.charCodeAt(0) - 0xdc00)).toString('utf8')) : word
  return whole.includes('${') ? whole.replace(/\u0000[^}]*/g, '') : (whole.split(NUL)[0] as string)
}

/**
 * What a check finds in a line, in the first of its readings where it finds something, else what the last one gives. Besides the readings of the shells there is one with every backslash
 * between double quotes taken out: the shell leaves a backslash there that escapes nothing to it, and the program that is given the word may take it out itself (a string in the code of node,
 * ruby or perl, the input of xargs or `read`, a pattern of find). The file it opens is then the one without it.
 */
export function inEitherReading<T>(find: () => T, isFound: (found: T) => boolean): T {
  const nameOf = ({ shells, isEachBackslashOut, joined }: Reading): string => JSON.stringify([[...shells].sort(([a], [b]) => a - b), isEachBackslashOut, [...joined].sort()])
  const known = new Set([nameOf(FIRST)])
  const open = [FIRST]
  // A line that is built from the one at hand may be judged while that one is read: the reading at hand is put back when this one ends.
  const outer = { reading, needed, level }
  try {
    for (;;) {
      reading = open.shift() as Reading
      needed = new Map()
      const found = find()
      if (isFound(found)) return found
      for (const made of needed.values()) {
        const other = made()
        if (known.has(nameOf(other))) continue
        known.add(nameOf(other))
        open.push(other)
      }
      if (open.length === 0) return found
      if (known.size > MOST_READINGS) throw new OutOfTime()
    }
  } finally {
    ;({ reading, needed, level } = outer)
  }
}

/**
 * The texts that `echo`, `print` or `printf` may print of one that it is given: as it is written, and with its escapes taken out. In a text of `echo` or `%b` a number in octal stands behind a zero,
 * and `\c` ends what is printed. A NUL is left out of what a substitution gives in bash, and ends the word in zsh.
 */
export function textsPrinted(text: string): readonly string[] {
  const written = [text, text.replace(/\\0([0-7]{1,3})/g, '\\$1'), ...(text.includes('\\c') ? [text.slice(0, text.indexOf('\\c'))] : [])]
  const made = written.flatMap((one) => [withoutEscapes(one, false), withoutEscapes(one, true)]).flatMap((one) => [one.replaceAll(NUL, ''), one.split(NUL)[0] as string])
  return [...new Set([text, ...made.map(settled)])]
}
