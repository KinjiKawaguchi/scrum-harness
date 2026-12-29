import { readBakeValues, type BakeHint, type BakeKind } from './compose-bake-values.ts'
import { checkTime } from './judging-time.ts'

/**
 * The paths that a file of builds makes by its own text: a name that stands for a text (a variable with its default, an attribute at the top of the file) is replaced by each text it may
 * stand for, and a call that joins or formats texts is done. The texts that come of it are scanned as the file is, so that a path made from a name is judged as one written out.
 */

/** The most rounds in which a value that names another value is put in. */
const MOST_ROUNDS = 8
/** The most letters of a text that is made, and of all the texts that are made of one file: more is more than a file of builds is read for. */
const MOST_LENGTH = 1024 * 1024
const MOST_TOTAL = 8 * 1024 * 1024
const NAME = '[A-Za-z_][\\w-]*'
const BRACED = new RegExp(`\\$\\{\\s*(${NAME})\\s*\\}`, 'g')
const BARE = new RegExp(`(?<=[=\\[,(?:]\\s*)(${NAME})(?=\\s*(?:[\\],)\\n}]|$))`, 'g')
const QUOTED_IN_BRACES = /\$\{\s*"((?:[^"\\\n]|\\.)*)"\s*\}/g
const JOIN = /\bjoin\(\s*"([^"\\\n]*)"\s*,\s*\[((?:\s*"[^"\\\n]*"\s*,?)*)\s*\]\s*\)/g
const FORMAT = /\bformat\(\s*"([^"\\\n]*)"((?:\s*,\s*"[^"\\\n]*")*)\s*\)/g
const LITERAL = /"([^"\\\n]*)"/g

export type BakeTexts = { readonly texts: readonly string[]; readonly isTooMany: boolean }

type Replace = (all: string, first: string, second: string) => string

const literalsOf = (list: string): string[] => [...list.matchAll(LITERAL)].map((found) => found[1] as string)

/** The text with each match of the pattern replaced, or null where the text would grow past the most letters. */
function replacedWithin(text: string, pattern: RegExp, replace: Replace): string | null {
  const pieces: string[] = []
  let length = 0
  let from = 0
  for (const found of text.matchAll(pattern)) {
    const start = found.index
    const made = replace(found[0], found[1] as string, found[2] as string)
    length += start - from + made.length
    if (length + (text.length - start) > MOST_LENGTH) return null
    pieces.push(text.slice(from, start), made)
    from = start + found[0].length
  }
  pieces.push(text.slice(from))
  return pieces.join('')
}

/** The text with the names replaced by what each stands for (as a text, or inside the braces of a text), the calls over texts done, and a text inside braces put in; null where it grows too much. */
function oneRound(text: string, chosen: ReadonlyMap<string, string>): string | null {
  const steps: readonly (readonly [RegExp, Replace])[] = [
    [BRACED, (all, name) => (chosen.has(name) ? `\${${chosen.get(name)}}` : all)],
    [BARE, (all, name) => chosen.get(name) ?? all],
    [QUOTED_IN_BRACES, (_all, inner) => inner],
    [JOIN, (_all, separator, list) => `"${literalsOf(list).join(separator)}"`],
    [
      FORMAT,
      (_all, pattern, rest) => {
        const given = literalsOf(rest)
        return `"${pattern.replace(/%[sdv]/g, () => given.shift() ?? '')}"`
      },
    ],
  ]
  let current: string | null = text
  for (const [pattern, replace] of steps) {
    current = replacedWithin(current, pattern, replace)
    if (current === null) return null
  }
  return current
}

/** The text made with one choice of what each name stands for, or null where it grows too much. */
function resolved(text: string, chosen: ReadonlyMap<string, string>, kind: BakeKind): string | null {
  let current = text
  for (let round = 0; round < MOST_ROUNDS; round += 1) {
    checkTime()
    const next = kind === 'json' ? replacedWithin(current, BRACED, (all, name) => chosen.get(name) ?? all) : oneRound(current, chosen)
    if (next === null) return null
    current = next
  }
  return current
}

/**
 * The texts that a file of builds comes to when each name stands for each text that it may: in the first, the first text of each name, in the second the second (or the last where it has fewer),
 * and so on. What the line gives for a variable comes before what the file gives. Empty where the text is no file of builds; too many where there is more than is read.
 */
export function bakeTexts(text: string, line: ReadonlyMap<string, string>, hint: BakeHint): BakeTexts {
  const read = readBakeValues(text, hint)
  if (read === null) return { texts: [], isTooMany: false }
  if (read.isTooMany) return { texts: [], isTooMany: true }
  const values = new Map(read.values)
  for (const [name, value] of line) values.set(name, [read.kind === 'json' ? value : `"${value.replace(/["\\\n]/g, '')}"`, ...(values.get(name) ?? [])])
  const most = Math.max(1, ...[...values.values()].map((one) => one.length))
  if (most * text.length > MOST_TOTAL) return { texts: [], isTooMany: true }
  const texts = new Set<string>()
  for (let at = 0; at < most; at += 1) {
    const chosen = new Map([...values].map(([name, one]) => [name, one[Math.min(at, one.length - 1)] as string]))
    const made = resolved(read.text, chosen, read.kind)
    if (made === null) return { texts: [], isTooMany: true }
    texts.add(made)
  }
  return { texts: [...texts], isTooMany: false }
}
