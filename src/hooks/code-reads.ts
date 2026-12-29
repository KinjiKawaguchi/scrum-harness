import { callsUnseen } from './bare-calls.ts'
import { argumentsOfEach } from './call-arguments.ts'
import { readCode } from './code-texts.ts'
import { checkTime } from './judging-time.ts'
import { asRead, languageOf, opensOtherwise, type Language } from './opens-otherwise.ts'
import { callsWhatItSets } from './set-names.ts'
import { worksOutNames } from './worked-out-names.ts'

/**
 * Whether code that an interpreter is given does nothing but read. The guard judges code that names one of its files by this: the code passes only when every call it makes is
 * one of a short list of calls that read (and the way it opens a file is a plain read), and not when it merely makes none of the calls the guard knows to write.
 */

/** Calls and words that change, move, link or remove a file, start another program, or evaluate a text, wherever they stand in the code: a string and a comment included. */
const CHANGES_OR_RUNS =
  /writeFile|writeSync|appendFile|copyFile|rename|symlink|unlink|rmSync|\.write\b|write_text|write_bytes|shutil|replace|truncate|createWriteStream|writelines|\bdump\(|copy(?!right)|cpSync|\bcp\b|move(?!d|ment)|\blink\b|FileUtils|File\.new|IO\.(?:new|popen|sysopen)|sysopen|chmod|chown|utimes|mkdir|\brm\b|remove|system|exec|spawn|popen|syscall|subprocess|eval|Function\(|__import__|import\(|fork|getattr|compile\(|openSync|FileIO|WriteStream|O_WRONLY|O_RDWR|O_CREAT|O_APPEND|O_TRUNC/

/** What starts another program or opens a pipe to one, wherever it stands in the code. */
const RUNS_ANYWHERE = /child_process|`|\$\(|\(\s*["']\s*\|/

/** What the code of every language says that is not a name: words that shape it, and the names of what it reads with. */
const WORDS = new Set(
  [
    // the shape of the code
    'import from as for in if else elif not and or is None True False with lambda def return try except finally pass yield while break continue do end then nil self this class',
    'const let var function new typeof of null undefined true false catch my our local use strict',
    // reading, and what it reads
    'json JSON os sys re pathlib Path environ env path join basename dirname exists isfile isdir expanduser abspath argv ARGV ENV',
    'read readline readlines read_text read_bytes readFileSync readFile readdirSync listdir foreach each_line lines gets load loads dumps parse stringify get keys values items length len size',
    'file_get_contents json_decode json_encode is_file file_exists',
    'File Dir glob exist file',
    'str int float bool list dict set tuple sorted reversed enumerate zip map filter reduce sum min max any all range repr type isinstance',
    'print puts p pp printf echo cat head tail jq sort wc console log error warn process require fs',
    'format split strip rstrip lstrip startswith endswith lower upper encode decode toString String Number Object Array entries includes indexOf slice concat forEach some every find flat flatMap trim test match',
    'open close chomp encoding utf8 utf-8 mode',
    // the interpreters of a line that gives its code on its input
    'python python3 node nodejs ruby perl php deno bun',
  ]
    .join(' ')
    .split(' '),
)

const STRING = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g

/** What runs inside a string that has braces in it (`f"{x}"`, `"#{x}"`, `"@{[x]}"`, `"${x}"`): the code in the braces, strings of it emptied. */
const inBraces = (inner: string): string => (inner.match(/[#$@]?\{[^}]*\}/g) ?? []).map((part) => withoutStrings(part)).join(' ')

/**
 * The code with the text of its strings emptied (a string is a value, not a call; the code in the braces of one is kept), a letter that marks a string (`f`, `r`, `b`, `u`) taken
 * off, and the lines that are a comment from their first character taken out. Quotes are matched within a line.
 */
function withoutStrings(code: string): string {
  return code
    .split('\n')
    .map((line) =>
      line
        .replace(/(?<![\w$.])[rbfuRBFU]{1,2}(?=['"])/g, '')
        .replace(STRING, (one) => (one.includes('{') ? `"${inBraces(one.slice(1, -1))}"` : '""'))
        .replace(/^\s*(?:#|\/\/).*$/, ''),
    )
    .join('\n')
}

/** The names the code makes itself: assigned, bound by `as`, `for`, `let`, `const`, `var`, `function`, `def`, `catch`, a lambda, an arrow function or a block. */
function definedIn(bare: string): ReadonlySet<string> {
  const names = new Set<string>()
  const take = (list: string | undefined): void => {
    for (const name of (list ?? '').split(/[\s,()*[\]{}]+/)) if (name !== '') names.add(name)
  }
  // The sign is not asked for, so that a list of names without one is read once and not again from each of its names.
  for (const match of bare.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*)(\s*(?:=(?!=|>)|:=|\+=))?/g)) if (match[2] !== undefined) take(match[1])
  for (const match of bare.matchAll(/\b(?:as|let|const|var|function|def|catch)\b\s*[[{(]?([\w$,\s]*)/g)) take(match[1])
  for (const match of bare.matchAll(/\bfor\s+\(?([\w$,\s()[\]{}]*?)\s+(?:in|of)\b/g)) take(match[1])
  for (const match of bare.matchAll(/\blambda\s+([\w,\s*]*):/g)) take(match[1])
  for (const match of bare.matchAll(/((?<![\w$])[A-Za-z_$][\w$]*|\([\w$,\s]*\))\s*=>/g)) take(match[1])
  for (const match of bare.matchAll(/\|([\w,\s]*)\|/g)) take(match[1])
  return names
}

/** Whether every call the code makes is a call that reads: each name in it is a word of the list, a name the code makes itself, or a constant (all capitals), and nothing is called by an alias or by the result of a call. */
function usesOnlyReadingWords(bare: string): boolean {
  // A call through an expression (`f()()`, `o[k]()`) or a name that is an alias of `open` is not a call by name.
  if (/[)\]]\s*\(/.test(bare) || /\bopen\b(?!\s*\()/.test(bare)) return false
  const defined = definedIn(bare)
  for (const match of bare.matchAll(/(?<![\w$])[@%$&]?([A-Za-z_][\w$]*)/g)) {
    const name = match[1] as string
    const before = bare[(match.index ?? 0) - 1]
    const after = bare.slice((match.index ?? 0) + match[0].length)
    const isCalled = /^\s*\(/.test(after)
    // A name after a dot is a call of what was read when it is called, and a key of it when it is not; a name the code made itself is not a call of anything on the list.
    if (before === '.') {
      if (isCalled || /^\s+(?:""|[\w$@%&-])/.test(after)) {
        if (!WORDS.has(name)) return false
      }
      continue
    }
    // A name the code made itself is not called: it can stand for anything the code was given, an alias of a call that writes.
    if (isCalled && !WORDS.has(name)) return false
    if (WORDS.has(name) || defined.has(name) || /^[A-Z][A-Z0-9_]*$/.test(name)) continue
    if (match[0].startsWith('$') || match[0].startsWith('@')) continue
    return false
  }
  return true
}

/** Whether every `open(` of the code opens for reading: the mode is not there, or is a plain `r`, `rb` or `rt` written out. */
function opensOnlyToRead(code: string): boolean {
  const starts = [...code.matchAll(/(?<![\w$])open\s*\(/g)]
  const calls = argumentsOfEach(code, starts.map((start) => start.index + start[0].length))
  if (calls === null) return false
  for (const [at, start] of starts.entries()) {
    const { args, end } = calls[at] as (typeof calls)[number]
    // What is taken apart, or given as `flags`, does not show how the file is opened; behind `open (a)` a comma gives the mode in ruby.
    if (args.some((one) => /^(?:\*|flags\s*=)/.test(one)) || (/\s\($/.test(start[0]) && /^\s*,/.test(code.slice(end)))) return false
    // `open(path, mode)`, and for a method (`Path(p).open(mode)`) the mode is the first argument.
    const isMethod = code[start.index - 1] === '.'
    const modeAt = isMethod ? 0 : 1
    const mode = args.find((one, index) => index === modeAt && one !== '' && !/^\w+\s*=/.test(one)) ?? args.find((one) => /^mode\s*=/.test(one))?.replace(/^mode\s*=\s*/, '')
    if (mode !== undefined && !/^(['"])[rbt<]*\1$/.test(mode)) return false
  }
  return true
}

/** The code as it is written, and as its language may read it. Both are judged: a comment or a string can end elsewhere in the second, and hide what the first shows. */
const readingsOf = (written: string): readonly string[] => [...new Set([written, asRead(written)])]

/** Whether the code changes or runs what the guard knows of: a change, a program, an `open` that is not for reading. It is the narrow judgment, which does not ask that the code reads with the calls of a list. */
export function changesOrRuns(written: string): boolean {
  return readingsOf(written).some((code) => RUNS_ANYWHERE.test(code) || CHANGES_OR_RUNS.test(code) || !opensOnlyToRead(code))
}

/** Code as one reader takes it apart: `plain` is the code, and `bare` the same with its strings emptied. */
type TakenApart = { readonly plain: string; readonly bare: string }

/** The code as it is read line by line, and sign by sign as each language that may run it does: null where that one cannot tell it apart from its strings. */
function takenApart(code: string, languages: ReadonlySet<Language | undefined>): readonly (TakenApart | null)[] {
  const byLine = { plain: code, bare: withoutStrings(code) }
  const bySign = [...languages].flatMap((language) => (language === undefined ? [] : [readCode(code, language)]))
  // What both read in the same way is judged once.
  return [byLine, ...bySign.filter((one) => one === null || one.plain !== byLine.plain || one.bare !== byLine.bare)]
}

/** Whether code that is taken apart reads and does nothing else. */
function onlyReads({ plain, bare }: TakenApart, programs: readonly string[], languages: ReadonlySet<Language | undefined>): boolean {
  checkTime()
  return opensOnlyToRead(plain) && !opensOtherwise(plain, programs) && usesOnlyReadingWords(bare) && !worksOutNames(plain, bare, languages, WORDS) && !callsWhatItSets(bare, languages, WORDS) && !callsUnseen(plain, bare, languages, WORDS)
}

/** Whether the code does nothing but read: it changes or runs nothing the guard knows of, opens a file only to read it, and makes no call but the calls that read. `programs`: what may run it, where that is known. */
export function isMerelyRead(written: string, programs: readonly string[] = []): boolean {
  const languages = new Set(programs.map(languageOf))
  return !changesOrRuns(written) && readingsOf(written).flatMap((code) => takenApart(code, languages)).every((one) => one !== null && onlyReads(one, programs, languages))
}
