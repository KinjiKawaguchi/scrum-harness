import { checkTime } from './judging-time.ts'
import { signsWritten } from './typed-lines.ts'

/**
 * The command lines that a script hands to a shell, for `osascript` and for the code of an editor. The script is not run or parsed: its texts are taken as they are written, and a name
 * that was given a text stands for that text where the script hands over a line, so that a line which is put together from parts is read as one.
 */

/** A text as a script writes it: in quotes, in backticks (JavaScript) or in double brackets (Lua). One that is left open goes on to the end. */
const TEXT = String.raw`"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|\x60[^\x60]*(?:\x60|$)|\[\[.*?(?:\]\]|$)`
/** An assignment with the name it gives: `set c to`, `property c :`, `c =`, `c +=`, `c ..=`. */
const ASSIGNS = String.raw`\bset\s+(?<set>\w+)\s+to\b|\bproperty\s+(?<property>\w+)\s*:|\b(?<name>\w+)\s*(?<adds>\+|\.{1,2})?=(?![=~])`
/** The end of a statement. A line of AppleScript goes on behind `¬`. */
const ENDS = String.raw`¬[^\S\n]*\n|(?<end>[\n;])`

/** A text without the signs around it, and with the signs that it names written out. */
const inside = (text: string): string =>
  text.startsWith('[[') ? text.slice(2).replace(/\]\]$/, '') : signsWritten(text.slice(1, text.endsWith(text[0] as string) ? -1 : undefined).replace(/\\(["'\\])/g, '$1'))

/** The texts that a script writes down. */
export const textsOfScript = (code: string): readonly string[] => [...code.matchAll(new RegExp(TEXT, 'gs'))].map(([text]) => inside(text))

/** What is passed over in AppleScript, where only `"` opens a text, and in JavaScript: the comments, and in AppleScript also the other quotes (`|don't|` is a name). A text is taken first. */
const PASSED_OVER = [String.raw`(?<text>"(?:[^"\\]|\\.)*(?:"|$))|--[^\n]*|#[^\n]*|\(\*.*?(?:\*\)|$)|['\x60]`, String.raw`(?<text>"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|\x60[^\x60]*(?:\x60|$))|\/\/[^\n]*|\/\*.*?(?:\*\/|$)`]

/** A script without its comments, as AppleScript and as JavaScript: a quote in a comment would turn what is in quotes behind it the other way round. */
export const withoutComments = (code: string): readonly string[] => PASSED_OVER.map((pattern) => code.replace(new RegExp(pattern, 'gs'), (found, text?: string) => (text === undefined ? ' ' : found)))

/** The text at the end of a script that is left open, or null. No script holds one: the quote stands in a comment, and what is behind it is script again. */
export const openTextOf = (code: string): string | null => {
  const last = [...code.matchAll(new RegExp(TEXT, 'gs'))].at(-1)?.[0]
  return last === undefined || (last.length > 1 && last.endsWith(last.startsWith('[[') ? ']]' : (last[0] as string))) ? null : inside(last)
}

/** From this length on nothing more is added to a line: a name that is added to itself again and again would grow without end. */
const MOST_IN_A_LINE = 20_000

/** What the calls in a script hand to a shell, each put together from its texts and from the names that were given one before it. `calls` is the pattern of a call up to its arguments. */
export function linesHandedOver(code: string, calls: string): readonly string[] {
  const values = new Map<string, string>()
  const lines: string[] = []
  let given: string | null = null
  let line: string | null = null
  const add = (text: string): void => {
    if (line !== null && line.length < MOST_IN_A_LINE) line += text
  }
  const finish = (): void => {
    if (line !== null && given === null) lines.push(line)
    else if (line !== null) values.set(given as string, line)
  }
  for (const { 0: found, groups = {} } of code.matchAll(new RegExp(`(?<text>${TEXT})|${ENDS}|${ASSIGNS}|(?<call>${calls})|(?<word>[A-Za-z_]\\w*)`, 'gis'))) {
    checkTime()
    const name = groups.set ?? groups.property ?? groups.name
    if (groups.text !== undefined) add(inside(found))
    else if (groups.word !== undefined) add(values.get(found) ?? '')
    else if (groups.end !== undefined || name !== undefined || groups.call !== undefined) {
      finish()
      given = name ?? null
      line = groups.end !== undefined ? null : name !== undefined && groups.adds !== undefined ? (values.get(name) ?? '') : ''
    }
  }
  finish()
  return lines
}
