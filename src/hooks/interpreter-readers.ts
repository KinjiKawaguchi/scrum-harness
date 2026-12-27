/**
 * Whether an interpreter that is given a file of the harness's store only reads: all its code stands in the line and only reads, and no option loads other code. A
 * script is a program the guard does not know.
 */
import { isMerelyRead } from './code-reads.ts'
import { readOptions } from './listed-options.ts'

/** The options each interpreter may have in front of its code, the option its code stands behind, and whether it takes that option again. */
type Interpreter = { readonly name: RegExp; readonly before: RegExp; readonly code: RegExp; readonly isRepeated?: true }

const NONE = /(?!)/
const INTERPRETERS: readonly Interpreter[] = [
  { name: /^python[\d.]*$/, before: /^-[BEIOPSRbdqsuv]+$/, code: /^-[BEIOPSRbdqsuv]*c$/ },
  { name: /^(?:node(?:js)?|bun)$/, before: /^--(?:experimental-strip-types|no-warnings)$/, code: /^(?:-e|-p|-pe|--eval|--print)$/, isRepeated: true },
  { name: /^perl[\d.]*$/, before: /^-[0aclnpsw]+$/, code: /^-[0aclnpsw]*[eE]$/, isRepeated: true },
  { name: /^ruby[\d.]*$/, before: /^-[0alnpsw]+$/, code: /^-[0alnpsw]*e$/, isRepeated: true },
  { name: /^php[\d.]*$/, before: NONE, code: /^-r$/ },
  { name: /^(?:lua[\d.]*|osascript|Rscript)$/, before: NONE, code: /^-e$/, isRepeated: true },
]

const interpreterOf = (name: string): Interpreter | undefined => INTERPRETERS.find((one) => one.name.test(name))

/** Behind the code, an interpreter may still read options of its own: only plain words, or what follows `--`. */
function areArguments(words: readonly string[]): boolean {
  const end = words.indexOf('--')
  return (end === -1 ? words : words.slice(0, end)).every((word) => !word.startsWith('-'))
}

type OnLine = { /** Where the first word stands that is no option in front of the code. */ readonly at: number; readonly places: readonly number[]; readonly after: readonly string[] }

/** The places of the code behind the code options from `at` on, and the words behind it. */
function codeFrom(rest: readonly string[], at: number, { code, isRepeated }: Interpreter): Omit<OnLine, 'at'> {
  if (!code.test(rest[at] ?? '')) return { places: [], after: rest.slice(at) }
  if (isRepeated !== true) return { places: [at + 1], after: rest.slice(at + 2) }
  const next = codeFrom(rest, at + 2, { code, isRepeated } as Interpreter)
  return { places: [at + 1, ...next.places], after: next.after }
}

/** The one reading of where an interpreter takes code from its line: behind its own options, never behind a script. */
function onLine(rest: readonly string[], interpreter: Interpreter): OnLine {
  const start = rest.findIndex((word) => !interpreter.before.test(word) || interpreter.code.test(word))
  const at = start === -1 ? rest.length : start
  return { at, ...codeFrom(rest, at, interpreter) }
}

/** The words of an interpreter that are code, which is judged as code and names no file of its own. */
export function codeWordsAt(name: string, rest: readonly string[]): ReadonlySet<number> {
  const interpreter = interpreterOf(name)
  return new Set(interpreter === undefined ? [] : onLine(rest, interpreter).places)
}

/** `python3 -m json.tool in` prints what is in `in`; a second file is the one it writes. */
function formats(rest: readonly string[], isStore: (word: string) => boolean): boolean {
  const read = readOptions(rest, { long: '--compact --json-lines --no-ensure-ascii --no-indent --sort-keys --tab', longValued: '--indent' })
  return read !== null && !isStore(read.operands[1] ?? '')
}

export type Code = { readonly heredocs: readonly string[]; /** The words of the line that the shell puts a value in. */ readonly filled: ReadonlySet<string>; readonly isStore: (word: string) => boolean }

/** Node runs what a path it loads holds, unless that is a `.json`: code that the line does not show. */
const LOADS_A_PATH = /\b(?:require|import|from)\b\s*\(?\s*(['"`])[./](?:(?!\1).)*(?<!\.json)\1/

export function interpreterReads(name: string, rest: readonly string[], { heredocs, filled, isStore }: Code): boolean {
  const interpreter = interpreterOf(name)
  if (interpreter === undefined) return false
  const { at, places, after } = onLine(rest, interpreter)
  // The module stands behind `-m` as a word of its own, or is stuck to it.
  if (interpreter.name.test('python') && rest[at]?.startsWith('-m') === true) {
    const isStuck = rest[at] !== '-m'
    const module = isStuck ? rest[at]?.slice(2) : rest[at + 1]
    const behind = rest.slice(at + (isStuck ? 1 : 2))
    // `zipfile -l` prints the names in an archive.
    if (module === 'zipfile') return behind.length === 2 && (behind[0] === '-l' || behind[0] === '--list')
    return module === 'json.tool' && formats(behind, isStore)
  }
  const shown = places.map((place) => rest[place] ?? '')
  const isFromInput = shown.length === 0 && heredocs.length > 0 && (rest[at] === undefined || rest[at] === '-')
  if (shown.length === 0 && !isFromInput) return false
  // A value that the shell puts into the code is code that the line does not show.
  if (shown.some((one) => filled.has(one)) || (isFromInput && heredocs.some((one) => /\$[A-Za-z_{(]/.test(one)))) return false
  const code = isFromInput ? heredocs : shown
  return areArguments(isFromInput ? rest.slice(at + 1) : after) && code.every((one) => isMerelyRead(one, [name]) && !LOADS_A_PATH.test(one))
}
