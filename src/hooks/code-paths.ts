import { effective, isInterpreter } from './command-reach.ts'
import { nameOf, onDisk } from './disk-names.ts'
import { LINE_EDITORS } from './editor-lines.ts'
import { fedAt } from './fed-input.ts'
import { fileOfAddress } from './folder-paths.ts'
import { inputOf } from './given-by-input.ts'
import { checkTime } from './judging-time.ts'
import { isInside, isPipedTo } from './pipes.ts'
import type { SimpleCommand } from './shell-words.ts'
import { printedBy } from './shown-values.ts'
import { toolOf } from './tool-names.ts'

/**
 * The paths in the code that a program is given, in its words or on its input: what a program does to a file does not depend on whether the path is an argument of it or stands in its code.
 */

/** The programs beside the interpreters that take code, as a word or on their input, and can open a file by a name in it: editors and databases, debuggers and `make`, the prompts of languages, other shells. Written as `nameOf` gives a name, which is in small letters only where the disk does not tell case apart: a program that is installed with a capital stands in both ways. */
const CODE_PROGRAMS = new Set(
  `awk tclsh expect swift sqlite3 duckdb gnuplot vim ed emacs lldb gdb make gmake irb pry jshell ipython ipython3 bpython ptpython pypy pypy3 micropython tsx ts-node ts-node-esm qjs electron
  R r julia elixir iex erl groovy groovysh scala kotlin guile racket clojure clj bb ghc ghci runghc ocaml nu pwsh powershell elvish xonsh`.split(/\s+/),
)
/** A runner of packages names a program with its version behind it (`npx tsx@4`). */
export const runsCode = (word: string): boolean => isInterpreter(nameOf(word)) || CODE_PROGRAMS.has(toolOf(word)) || CODE_PROGRAMS.has(nameOf(word).replace(/(?<=\w)@.*$/, ''))

/** What stands around a path in code: quotes, and the signs of the code itself. A path with a space in it is one between quotes. */
const AROUND_A_STRING = /["'`]/
const AROUND_A_PATH = /["'`(){}<>,;|\s]+/
/** The same with the `=` in front of a value and the `:` between two paths. A path may have them in it too, so code is read in both ways. */
export const AROUND_A_VALUE = /["'`(){}<>,;|=:\s]+/

/** The paths in texts of code, with those that the code puts together from texts one after the other (`"a/" + "b"`), and as the names of a path (`home / "a" / "b"`, `join("a", "b")`). */
export function pathsInCode(texts: readonly string[]): ReadonlySet<string> {
  const code = texts.flatMap((text) => [text, text.replace(/["'`]\s*(?:[+.]\s*)?["'`]/g, ''), text.replace(/["'`]\s*[/,]\s*["'`]/g, '/')])
  return new Set(code.flatMap((text) => [...text.split(AROUND_A_STRING), ...text.split(AROUND_A_PATH), ...text.split(AROUND_A_VALUE)]).map((path) => fileOfAddress(path.replace(/^[<>+\s]+/, ''))).filter((path) => path.includes('/')))
}

/** The editors with commands of a line, whose code opens a file by a command of a letter or two, and whose words may all be code. */
const isEditor = (program: string): boolean => LINE_EDITORS.has(program) || program === 'ed'
/** Programs with a language of their own that has a command to write a file or to run one, and that read a path as an argument like any other. */
const SMALL_LANGUAGES = new Set('m4 gm4 just cmake psql pgcli mysql mycli mariadb litecli sqlcmd clickhouse-client mongosh smbclient lftp sftp ftp debugfs xmllint less octave octave-cli maxima gp'.split(' '))
/** Whether a program may write a file that its code names. What the code of an interpreter and of awk does is told by its calls. */
const writesByCode = (program: string): boolean => isEditor(program) || SMALL_LANGUAGES.has(program) || (program !== 'awk' && !isInterpreter(program) && runsCode(program))

/** The commands of a terminal multiplexer that write a file, which is a word behind them. tmux takes the start of a name for the name. */
const SAVES = /^(?:save(?:b|-[a-z]*)?|hardcopy(?:dir)?|writebuf|logfile)$/
/** The input of a program, as the name of a file. */
const INPUT = /^(?:-|\(\)|\/dev\/(?:stdin|fd\/\d+))$/
/** Whether a program is told by an option to take something from its input: in the next word, or stuck to the option. The option may stand behind letters that take no value. */
const takesFromInput = (words: readonly string[], option: RegExp): boolean => words.some((word, index) => { const found = option.exec(word); return found !== null && INPUT.test(found[1] === '' ? (words[index + 1] ?? '') : (found[1] as string)) })
/** Whether curl takes its options from its input. */
const readsOptions = (words: readonly string[]): boolean => takesFromInput(words, /^(?:-[A-Za-z#0-9]*?K|--config=?)(.*)$/)
/** Whether sed takes its code from its input. */
const readsScript = (words: readonly string[]): boolean => takesFromInput(words, /^(?:-[A-Za-z]*?f|--fi(?:le?)?=?)(.*)$/)

/** The commands of an editor that take a file, where its path stands right behind them (`w!/path`, `+e~/path`, `/a/w~/path`). */
const TAKES_A_FILE = /(?<![A-Za-z])(?:[efnrwx]|wq|wn|write|sav(?:eas)?|edit|file|vi|sp|vs|new|up(?:date)?)!?(?=[~/$])/gi
/** The most of them that are looked at in one path, from its end, since a folder may have the name of a command. */
const MOST_COMMANDS = 20
const behindCommands = (path: string, command = TAKES_A_FILE): readonly string[] => [...path.matchAll(command)].slice(-MOST_COMMANDS).map((found) => path.slice(found.index + found[0].length))
/** Whether a text may be the name of a file by itself, and no code. */
const mayBeName = (text: string): boolean => /^[/~.$]\S*$/.test(text)
/** Where a command can start in code: at the start of a line, behind a sign that ends another one or opens a text, or behind a word that runs one. */
const STARTS = String.raw`(?<=(?:^|[\n;|&(){}"'\`\\.:@!>]|\b(?:then|do|else|silent!?|call|exec|execute|builtin|command))[ \t]{0,8})`
/** A folder that code goes to, by a command or by a call of its language. */
const GOES_TO = new RegExp(String.raw`(?:${STARTS}(?:[lt]?cd|chdi?r?|chdir)\b|(?<![\w-])(?:chdir\b(?=\s*\()|(?:cwd|default-directory|nvim_set_current_dir|set-location|setwd)\b))!?["']?[\s("'{:=]*([^"'\`(){}<>,;|&\n]+)`, 'gi')
/** The folders that code goes to: each as it is written, and from the one in front of it. */
function foldersInCode(codes: readonly string[]): readonly string[] {
  const written = codes.flatMap((code) => [...code.matchAll(GOES_TO)].map((found) => (found[1] as string).trim()))
  let folder = ''
  return [...new Set(written.flatMap((one) => { checkTime(); folder = /^[~/$]/.test(one) || folder === '' ? one : `${folder}/${one}`; return [one, folder] }))]
}
/** A class or a sign by name inside brackets: seds do not all end such brackets at the same place, so a script that holds one is searched as any other. */
const NAMED_IN_BRACKETS = /\[[:.=]/
/** The longest name of a file that is looked for in the code of `sed`. */
const MOST_OF_NAME = 4096
/** The files that the code of `sed` writes: what stands behind its command `w`, or behind the flag of a replacement, up to the end of the line. A word that may be a file it reads has a `w` in the names of its folders, so there the command is one that stands by itself. */
const writtenBySed = (codes: readonly string[]): readonly string[] =>
  codes.flatMap((code) => (mayBeName(code) ? behindCommands(code, /(?<![A-Za-z0-9])[gpime0-9]*w(?=[~/$])/gi) : code.split('\n').flatMap(behindW))).filter((name) => /^(?:[/~$.]|[\w-]+(?:[/.]|$))/.test(name))
function behindW(line: string): readonly string[] {
  checkTime()
  return [...line.slice(-MOST_OF_NAME).matchAll(/w(?=[ \t]*([^ \t].*)$)/gi)].map((found) => found[1] as string)
}

type InCode = { /** The places that the code names */ readonly places: readonly string[]; /** The folders that it goes to, from which it may name them */ readonly folders: readonly string[] }

/** The places that the code of a program may write to. `given` are the texts on its input. */
export function placesInCode(words: readonly string[], given: readonly string[], expression: number | null = null): InCode {
  const program = toolOf(words[0] ?? '')
  const only = (places: readonly string[]): InCode => ({ places, folders: [] })
  if (program === 'sed') return only(writtenBySed([...words.filter((word, at) => at > 0 && (at !== expression || NAMED_IN_BRACKETS.test(word))), ...(readsScript(words) ? given : [])]))
  if (program === 'curl') return only(readsOptions(words) ? [...pathsInCode(given)] : [])
  if (program === 'tmux' || program === 'screen') return only(words.some((word) => SAVES.test(word)) ? words.slice(1) : [])
  if (!writesByCode(program)) return only([])
  const codes = [...words.slice(1).filter((word) => isEditor(program) || /[\s()'"]/.test(word)), ...given]
  // A text with a space in it is a path only where it starts as one; else it is code.
  const paths = [...pathsInCode(codes)].filter((path) => !/\s/.test(path) || /^[~/$.]/.test(path)).flatMap((path) => (isEditor(program) ? [path, ...behindCommands(path)] : [path])).flatMap((path) => [path, path.replaceAll('\\', '')])
  const names = codes.flatMap((code) => code.split(AROUND_A_PATH)).filter((name) => (isEditor(program) ? /^[\w.-]+$/ : /^[\w-]+\.\w+$/).test(name))
  return { places: [...new Set([...paths, ...names])], folders: foldersInCode(codes) }
}

/**
 * Whether the code of a program may write a guarded file. From a folder that the code goes to, a place is looked at where the folder is a guarded one itself, or where the place has one of
 * the names on the way to a guarded file (`spellings`), or signs that may stand for one: every folder with every place would be too many for a long text.
 * `expression` is the place of a script of `sed` that is known to hold no command that writes (sed-expression.ts): no file is looked for in it, unless it names a class in brackets.
 */
export function writesInCode(words: readonly string[], given: readonly string[], isGuarded: (word: string) => boolean, spellings: readonly string[], expression: number | null = null): boolean {
  const { places, folders } = placesInCode(words, given, expression)
  if (places.some(isGuarded)) return true
  const names = new Set(spellings.flatMap((spelling) => onDisk(spelling).split('/')))
  const mayLead = places.filter((place) => /[*?[$]/.test(place) || onDisk(place).split('/').some((name) => names.has(name)))
  return folders.some((folder) => (isGuarded(folder) ? places : mayLead).some((place) => { checkTime(); return isGuarded(`${folder}/${place}`) }))
}

/** What a command prints, as far as the line shows it, and the texts that it is given itself. Where one may be the name of a file that is read, only what a command in it names is taken. */
function textsOf(command: SimpleCommand): readonly string[] {
  const { heredocs, inputs } = command
  const words = effective(command.words)
  const printed = /^(?:echo|printf|print|yes)$/.test(nameOf(words[0] ?? '')) ? [words.slice(1).join(' '), ...printedBy(command)] : []
  return [...(heredocs ?? []), ...(inputs ?? []).flatMap((text) => (mayBeName(text) ? behindCommands(text) : [text])), ...printed]
}
/** Whether a function of the line prints into a pipe, or in a process that the command reads. */
function callsFunction(commands: readonly SimpleCommand[], command: SimpleCommand): boolean {
  const names = new Set(commands.flatMap(({ words, definesFunction }) => (words[0] === 'function' ? words.slice(1, 2) : definesFunction === true ? words.slice(-1) : [])))
  return names.size > 0 && commands.some((one) => (one.isPiped === true || isInside(one, command)) && one.words.some((word) => word.split(/\s+/).some((name) => names.has(name))))
}
/** Whether a program shows its input and takes no command from it: a pager, or `vim -` with no option that could make it a script. Under the name `ex` the `-` stands for a script. */
const showsItsInput = (words: readonly string[]): boolean =>
  toolOf(words[0] ?? '') === 'less' || (toolOf(words[0] ?? '') === 'vim' && nameOf(words[0] ?? '') !== 'ex' && words.includes('-') && words.slice(1).every((word) => /^-[RMn]?$/.test(word)))
/** The code that a program is given on its input: its own texts, or what is printed into its pipe or by a process that it reads. */
export function codeGiven(commands: readonly SimpleCommand[], at: number, words: readonly string[]): readonly string[] {
  const program = toolOf(words[0] ?? '')
  if (showsItsInput(words) || (program !== 'sed' && program !== 'curl' && !writesByCode(program))) return []
  const command = commands[at] as SimpleCommand
  const printsByFunction = callsFunction(commands, command)
  const own = textsOf({ words: [], redirects: [], heredocs: command.heredocs, inputs: command.inputs })
  // `<(…)` stands among the words or the texts as a group: what is printed in it is read as a file. What a function prints there is told from the whole line.
  const read = [...words, ...(command.inputs ?? [])].includes('()') ? commands.filter((one) => printsByFunction || isInside(one, command)).flatMap(textsOf) : []
  if ((own.length + read.length > 0 && !isPipedTo(commands, at)) || !fedAt(commands, at).atAll) return [...own, ...read]
  // Another function does not count. A program that stands in one has no pipe in front of it, and there the whole line is read.
  const line = commands.map((one) => ({ ...one, definesFunction: undefined }))
  const piped = printsByFunction ? commands.flatMap(textsOf) : inputOf(line, at, () => commands.flatMap(textsOf), textsOf)
  return [...new Set([...own, ...read, ...piped])]
}
