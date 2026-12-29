import { argumentsFrom, argumentsOfEach } from './call-arguments.ts'
import { takesFromOtherSources } from './node-sources.ts'
import type { Language } from './opens-otherwise.ts'

/**
 * The ways in which code reaches a call, a variable or a mode without its name standing where a call stands: a function that is handed on and not called, a name put together from
 * texts, a variable reached by its name. `code-reads.ts` judges the names that are called; this asks that no other name can stand for a change.
 */

/** What python code reads of an object without a call: the parts of a path, of a file's state, of an error, and what `sys`, `os` and `string` say of the machine. */
const PYTHON_VALUES = new Set(
  'name stem suffix suffixes parent parents parts anchor args msg lineno colno pos doc code reason errno strerror filename stdin stdout stderr version version_info major minor micro platform maxsize executable sep linesep pathsep devnull curdir ascii_letters digits hexdigits punctuation'.split(' '),
)
/** An attribute, called or not: one that is called is a word that reads. A digit alone in front of the dot is a number (`1.e5`). */
const PYTHON_ATTRIBUTE = /(?<!(?<![\w.])\d+)\.\s*([A-Za-z_]\w*)/g
/** A name that says itself what it is: a constant, an error, a state of a file, or one of python's own names, which `opens-otherwise.ts` judges. */
const PYTHON_KIND = /^(?:[A-Z][A-Z0-9_]*|[A-Z]\w*(?:Error|Exception)|st_\w+|__\w+__)$/
const handsOnInPython = (bare: string, words: ReadonlySet<string>): boolean => [...bare.matchAll(PYTHON_ATTRIBUTE)].some(([, name = '']) => !words.has(name) && !PYTHON_VALUES.has(name) && !PYTHON_KIND.test(name))

/** An assignment, with or without an operator, and no comparison or match. */
const SETS = String.raw`\s*(?:\*\*|\|\||&&|\/\/|[.x+*/%|&^-])?=(?![=~>])`
/** What is behind a variable that is reached by the name another one holds: its keys and places. */
const PLACES = String.raw`(?:\s*(?:->\s*)?(?:\[[^\]]*\]|\{[^{}]*\}))`
const PERL = [
  // A function by the name that a text or a variable holds, and one that runs at a warning.
  /&\s*[{$]/, /->\s*(?:[(&]|\$(?!#?\*))/, /\bSIG\b/,
  // A variable by the name that another one holds, where it is set, and the table that holds them all.
  new RegExp(String.raw`[@$%*]\$+\w+${PLACES}*${SETS}`), new RegExp(String.raw`[@$%*]\{[^{}]*\}${PLACES}*${SETS}`), new RegExp(String.raw`\$\w+\s*->\s*\[[^\]]*\]${PLACES}*${SETS}`), /->\s*\{[^{}]*\}\s*=\s*\\/, /[$%@](?:main)?::(?:\{|\W|$)/,
  /\([^()=;]*[@$%*](?:\$+\w|\{)[^()=;]*\)\s*=(?![=~>])/,
]
/** The items of a list that is reached by a name, and one of them set in place. */
const PERL_LIST = /@\s*[{$]/
const PERL_ITEM = new RegExp(String.raw`\$_${SETS}`)
const PERL_LOOP = new RegExp(String.raw`\bfor(?:each)?\s+(?:my\s+)?\$(\w+)\s*\([^()]*@\s*[{$]`, 'g')
const perlSetsItems = (bare: string): boolean => PERL_LIST.test(bare) && (PERL_ITEM.test(bare) || [...bare.matchAll(PERL_LOOP)].some(([, item = '']) => new RegExp(String.raw`[$]${item}(?!\w)${SETS}`).test(bare)))

/** A function, a class or a part of one that php takes by the name a text, a variable or braces give, and a variable by such a name. */
const PHP = [/\bnew\s*[^\w\s\\]/, /\$\w+\s*::/, /["']\s*\(/, /\$\w+\s*\(/, /\}\s*\(/, /\$\s*[{$]/]

/** The module of files as node code names it, and what it is bound to. */
const FILES = String.raw`(?<quote>["'])(?:node:)?fs(?:\/promises)?\k<quote>`
const REQUIRED = new RegExp(String.raw`\brequire\s*\(\s*${FILES}\s*\)`, 'g')
const IMPORTED = new RegExp(String.raw`\bimport\s+([^"';]*?)\s*from\s*${FILES}`, 'g')
/** The names in an import that stand for the whole of the module. */
const WHOLE = /^[\w$]+|(?<=\*\s*as\s+)[\w$]+/g
const PLAIN_LIST = /\{([\w$\s,]*)\}\s*(?:=|from)\s*$/
const PROMISES = /^\s*\.\s*promises\b(?!\s*\??[.[(])/
const PROMISES_TAKEN = /\{\s*promises\s*(?::|as)\s*([\w$]+)\s*\}\s*(?:=|from)\s*$/
/** What else of the module only reads, where it is taken and not called. */
const FILE_READS = new Set('existsSync statSync lstatSync realpathSync accessSync readdir stat lstat access constants'.split(' '))
/** How node is told to read: an encoding, alone or as the one option, or what is called when it is done. */
const PLAIN_READING = /^(?:(["'])[\w-]*\1|null|undefined|\{\s*(?:(["']?)encoding\2\s*:\s*(?:(["'])[\w-]*\3|null)\s*,?\s*)?\}|(?:async\s+)?(?:\([\w$\s,{}]*\)|[\w$]+)\s*=>.*|(?:async\s+)?function\b.*|console\.(?:log|error))$/s

/** The names of the list that braces hold (`{ readFileSync, a }`), or none where it gives a name another one. */
const listed = (list: string): readonly string[] => list.split(',').map((one) => one.trim()).filter((one) => one !== '')

/** What stands in front of a place, as far back as a list of names goes: a longer one is not read, and counts as one that is not plain. */
const inFrontOf = (code: string, at: number): string => code.slice(Math.max(0, at - 1_000), at)

/** Whether the module of files is used for anything but to call it by a name that reads: every place it stands in is looked at, under each name it has. */
function handsOnFiles(code: string, bare: string, words: ReadonlySet<string>): boolean {
  const isRead = (behind: string): boolean => {
    const name = /^\s*\??\.\s*(?:promises\s*\??\.\s*)?([\w$]+)/.exec(behind)?.[1]
    return name !== undefined && (words.has(name) || FILE_READS.has(name))
  }
  const isTakenPlainly = (before: string): boolean => {
    const list = PLAIN_LIST.exec(before)?.[1]
    return list !== undefined && listed(list).every((name) => words.has(name) || FILE_READS.has(name))
  }
  const names = new Set(['fs', ...[...code.matchAll(IMPORTED)].flatMap(([, taken = '']) => taken.match(WHOLE) ?? [])])
  for (const one of code.matchAll(REQUIRED)) {
    const before = inFrontOf(code, one.index)
    const behind = code.slice(one.index + one[0].length)
    const name = PROMISES_TAKEN.exec(before)?.[1] ?? /(?<![\w$.])([\w$]+)\s*=\s*$/.exec(before)?.[1]
    if (name !== undefined && (PROMISES.test(behind) || !/^\s*\??[.[]/.test(behind))) names.add(name)
    else if (!isRead(behind) && !isTakenPlainly(before)) return true
  }
  // A name behind a dot is a key, and behind three of them (`...fs`) it is not.
  return [...bare.matchAll(/(?<![\w$]|(?<!\.\.)\.)[\w$]+/g)].some((one) => {
    if (!names.has(one[0])) return false
    const before = inFrontOf(bare, one.index)
    const behind = bare.slice(one.index + one[0].length)
    return !isRead(behind) && !PROMISES_TAKEN.test(`${before}${one[0]} } =`) && !/^\s*=\s*(?:require\b|await\b)/.test(behind) && !(/\b(?:import|as)\s+$/.test(before) && /^\s+from\b/.test(behind)) && !isTakenPlainly(before)
  })
}

/** Whether a read of node is given anything but a plain encoding, or is handed on to be given what does not show. */
function readsOtherwise(code: string, bare: string): boolean {
  const read = argumentsOfEach(code, [...code.matchAll(/\breadFile(?:Sync)?\s*\(/g)].map((one) => one.index + one[0].length))
  if (read === null) return true
  const calls = read.map(({ args }) => args)
  // A variable is as plain as its text where the code says its name only to set it once and to read with it.
  const isPlainText = (how: string): boolean =>
    /^\w+$/.test(how) && new RegExp(`\\b(?:const|let|var) ${how} ?= ?(["'])[\\w-]*\\1 ?;`).test(code) && [...code.matchAll(/[\w$]+/g)].filter(([name]) => name === how).length === 1 + calls.filter((args) => args[1] === how).length
  const isPlain = (how: string): boolean => PLAIN_READING.test(how) || isPlainText(how)
  if (calls.some(([file = '', how]) => file.startsWith('...') || (how !== undefined && how !== '' && !isPlain(how)))) return true
  return /\breadFile(?:Sync)?\b(?!\s*\()/.test(bare.replace(/\{[\w$\s,]*\}(?=\s*(?:=|from\b))/g, ''))
}

/** Whether a text is put together from others: a string with an operator or a call beside it, or one with an escape in it. */
const isPutTogether = (text: string): boolean => /["']/.test(text) && !/^\s*(?:"[^"\\]*"|'[^'\\]*')\s*$/.test(text)
const KEY = /(?<=[\w$)\]}]\s*(?:\?\.\s*)?)\[|(?<=[{,]\s*)\[(?=[^[\]]*(?:\[[^[\]]*\][^[\]]*)*\]\s*[:(])/g

/** The longest name in brackets that is read. */
const MOST_KEY = 1_000
/** What the bracket that ends in front of `from` holds. One that does not close within the longest name is given as put together. */
function heldAt(code: string, from: number): string {
  const { args, end } = argumentsFrom(code.slice(from, from + MOST_KEY), 0)
  return end >= MOST_KEY ? '"" + ""' : args.join(',')
}

/** A file of data by its path, however the path is put together. */
const DATA_FILE = /\.json["']\s*\)*\s*$/

/** Whether code of node takes a part of an object, or a module, by a name that it puts together, in the brackets or in a variable that stands there. */
function putsKeysTogether(code: string): boolean {
  const modules = [...code.matchAll(/\brequire\s*\(/g)].map((one) => heldAt(code, one.index + one[0].length)).filter((one) => !DATA_FILE.test(one))
  const keys = [...[...code.matchAll(KEY)].map((one) => heldAt(code, one.index + 1)), ...modules]
  if (keys.some(isPutTogether)) return true
  const names = new Set(keys.map((key) => key.trim()))
  const set = argumentsOfEach(code, [...code.matchAll(/(?<![\w$.])([\w$]+)\s*=(?![=>])/g)].filter((one) => names.has(one[1] as string)).map((one) => one.index + one[0].length))
  return set === null || set.some(({ args }) => isPutTogether(args[0]?.split(';')[0] ?? ''))
}

/** Whether code can reach a change by a name that does not stand where it is called. `bare`: the code with its strings emptied. `words`: the names of what reads. */
export function worksOutNames(written: string, bareCode: string, languages: ReadonlySet<Language | undefined>, words: ReadonlySet<string>): boolean {
  // One space for a run of them, so that a rule which allows any number has only one way to match them.
  const [code, bare] = [written, bareCode].map((one) => one.replace(/\s+/g, ' ')) as [string, string]
  return (
    (languages.has('python') && handsOnInPython(bare, words)) ||
    (languages.has('perl') && (PERL.some((way) => way.test(bare)) || perlSetsItems(bare))) ||
    (languages.has('php') && PHP.some((way) => way.test(bare))) ||
    (languages.has('node') && (takesFromOtherSources(code, bare) || handsOnFiles(code, bare, words) || readsOtherwise(code, bare) || putsKeysTogether(code)))
  )
}
