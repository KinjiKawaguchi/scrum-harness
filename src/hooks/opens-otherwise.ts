import { nameOf } from './disk-names.ts'
import { usualName } from './tool-names.ts'

/**
 * The ways in which the code of one language opens a file for writing with nothing but names that read in another: an object that stands for a file, a mode given as an option, a handle whose
 * variable holds the file, a list of files that is changed in place. `code-reads.ts` judges the calls by name, for every language alike; this adds what only the language tells.
 */

export type Language = 'perl' | 'ruby' | 'python' | 'R' | 'node' | 'php'
const LANGUAGES: readonly (readonly [Language, RegExp])[] = [['perl', /^perl/], ['ruby', /^ruby/], ['python', /^python/], ['R', /^[Rr]script$/], ['node', /^(?:node|deno|bun)/], ['php', /^php/]]
/** The language of the code that a program runs, where it is one of those that have rules of their own. */
export const languageOf = (program: string): Language | undefined => LANGUAGES.find(([, names]) => names.test(usualName(nameOf(program).replace(/^=/, ''))))?.[0]

/** Code as its language reads it: a letter of another width is the plain one, and a line that ends in a backslash goes on in the next. */
export const asRead = (code: string): string => code.normalize('NFKC').replace(/\\\n/g, '')

/** A reader of JSON is the one object that code which only reads makes. */
const JSON_READER = /\bJSON(?:::\w+)*\s*->\s*new\b|\bnew\s+JSON\b/g
const PERL = [
  // An object, by its class or by a variable that holds the name of one.
  /(?:->|::)\s*new\b/, /(?<![$@%\w])new\s*(?:\s[$A-Z:]|\{)/, /->\s*\$\{/, /->\s*open\b/,
  // The files that `<>` opens, with the mode that stands in front of their names, and the change in place.
  /[@*]\{?ARGV\b/, /::ARGV\b|["']ARGV["']/, /\bARGV\s*\[(?:[^[\]]|\[[^\]]*\])*\]\s*(?:\|\||&&|\/\/|[.x+*-])?=(?![=~])/, /\(\s*(?:[^()=;]*,\s*)?\$ARGV\s*\[[^()=;]*\)\s*(?:=(?![=~])|\{)/, /\$\^I|\$\{\^/,
  // A variable by a name that the code puts together, and a name that is given to another variable.
  /[@$*%]\{\s*["']/, /\*\w+\s*=/,
]
/** The mode of a file as an option, where it is not plainly one to read with. */
const READ_MODE = /\bmode:\s*(["'])r[bt]?(?::[\w|-]+)?\1/g
const RUBY = [
  // One of the names below that stands for a file, and options that are put together.
  /\b(?:Array|String|Object)\s*=(?![=~])/, /\*\*\s*[{a-z]/,
  /(?<!\b(?:Array|String|Object))\s*(?:\.|::)\s*new\b/, /\b(?:mode|flags)\b/,
  // `open (a), b` gives both.
  /\bopen\s*\([^()]*\)\s*,/,
  // An option whose name the code works out.
  /(?<!(?:["']|(?<!:):\w+|(?<![\w.])\d+)\s?)=>/,
  // The name of an option that is written with escapes, or put together.
  /\\(?:[ux]|[0-7]{2})/, /\}["']\s*:(?!:)/,
  /\$-i|\binplace_mode\b/,
  // A program in the place of a file.
  /["']\s*\|\s*[^\s"'|]/,
]
/** The name of an option where it is the key of what was read. */
const KEY_READ = /(?<=[\w)\]])\[\s*(?:(["'])(?:mode|flags)\1|:(?:mode|flags))\s*\]/g
/** A list of the arguments that is only copied. */
const ARGUMENTS_READ = /=\s*@ARGV\s*(?=;|$)/g
/** The names of what node writes with, put together, and the way it opens a file, as an option of a read. */
const NODE = [/\bfs(?:\s*\.\s*promises)?\s*\[|\bfs["']\s*\)(?:\s*\.\s*promises)?\s*\[/, /(?<!\.)\bflag\b(?!["']\s*\])/]
/** The calls of R that write a file and have the name of one that reads elsewhere. */
const R = /\b(?:file|cat)\s*\(/
/** What an object holds of its own workings, which has every function by its name. */
const PYTHON = [/\.\s*__(?!(?:name|file|doc|version|len)__)\w+__/]

/** Whether `open` is given a list that is taken apart, or, in perl, a handle alone: neither shows how the file is opened. A path that is written out is no handle. */
const OPENS_A_LIST = /(?<![\w$])open\s*\((?:[^()]*,)?\s*\*/
const OPENS_A_HANDLE = /(?<![\w$])open\s*\((?!\s*(["'])[^"'()$@]*[/.][^"'()$@]*\1\s*\))(?:[^(),]|\([^(),]*\))*(?:,|=>)?\s*\)/

/** Whether code opens a file in a way that `code-reads.ts` does not see. `programs`: what may run the code. */
export function opensOtherwise(written: string, programs: readonly string[]): boolean {
  // One space for a run of them, so that a rule which allows any number has only one way to match them.
  const code = written.replace(/\s+/g, ' ')
  const languages = new Set(programs.map(languageOf))
  const has = (ways: readonly RegExp[], text: string): boolean => ways.some((way) => way.test(text))
  return (
    OPENS_A_LIST.test(code) ||
    (languages.has('R') && R.test(code)) ||
    (languages.has('perl') && (has(PERL, code.replace(JSON_READER, '').replace(ARGUMENTS_READ, '')) || OPENS_A_HANDLE.test(code))) ||
    (languages.has('ruby') && has(RUBY, code.replace(READ_MODE, '').replace(KEY_READ, ''))) ||
    (languages.has('python') && has(PYTHON, code)) ||
    (languages.has('node') && has(NODE, code))
  )
}

/** The options of perl and of ruby that take the rest of their word, so that no letter behind them is an option. */
const IN_PLACE = { perl: /^-(?:(?![eEmMIFxCD])[A-Za-z0-9])*i/, ruby: /^-(?:K[A-Za-z]|(?![erIEFKCTx])[A-Za-z0-9])*i/ }
/** A file in front of whose name perl reads how to open it, also as the value of a variable (`-s`). */
const OPENED_TO_WRITE = /^(?:-\w+=)?\s*(?:\+?>|\+<|\|)\s*/

/** The option of python that names a module, alone or behind others that take nothing (`-um`), and what stands in the same word. */
const MODULE_OPTION = /^-[bBdEhiIOPqRsSuvVx]*m(.*)$/
/** The modules of python that change what an argument names, wherever it stands. */
const MODULES_THAT_CHANGE = new Set(['venv', 'fileinput', 'lib2to3', 'runpy'])
/** The modules of python that write the file an option names. */
const MODULES_THAT_WRITE = new Set(['cProfile', 'profile', 'zipfile', 'tarfile', 'zipapp', 'pickletools', 'trace'])
const WRITTEN_FILE = /^(?:-[A-Za-z]*[ocfC]|--(?:o|cr|cov|f)[a-z]*)$/

/** Whether a module of python that `words` starts with, and gives its arguments to, writes a guarded file. */
function moduleWrites(words: readonly string[], isGuarded: (word: string) => boolean): boolean {
  const [module = '', ...behind] = words
  if (MODULES_THAT_CHANGE.has(module)) return behind.some(isGuarded)
  if (MODULES_THAT_WRITE.has(module)) return behind.some((word, index) => (WRITTEN_FILE.test(behind[index - 1] ?? '') && isGuarded(word)) || (word.startsWith('-') && isGuarded(word.replace(/^-[ocfC]/, ''))))
  // It reads its first file and writes its second.
  return /^json(?:\.tool)?$/.test(module) && behind.filter((word, index) => !/^-./.test(word) && behind[index - 1] !== '--indent').slice(1).some(isGuarded)
}

/** Whether an interpreter writes a guarded file that its own arguments name, whatever its code does. */
export function writesByItsArguments(words: readonly string[], isGuarded: (word: string) => boolean): boolean {
  const language = languageOf(words[0] ?? '')
  const rest = words.slice(1)
  if (language === 'perl' || language === 'ruby') {
    if (rest.some((word) => IN_PLACE[language].test(word)) && rest.some(isGuarded)) return true
    return language === 'perl' && rest.some((word) => OPENED_TO_WRITE.test(word) && isGuarded(word.replace(OPENED_TO_WRITE, '')))
  }
  return language === 'python' && rest.some((word, index) => {
    const inWord = MODULE_OPTION.exec(word)?.[1]
    return inWord !== undefined && moduleWrites([...(inWord === '' ? [] : [inWord]), ...rest.slice(index + 1)], isGuarded)
  })
}
