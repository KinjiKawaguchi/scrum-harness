import { accessSync, constants, lstatSync, opendirSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { effective } from './command-reach.ts'
import { resolved } from './folder-paths.ts'
import type { PlacedCommand } from './folder-shorthands.ts'

/** A line that starts with a `cd` to a folder written plainly, with what joins it to the rest. */
const STARTS_WITH_A_MOVE = /^\s*cd[ \t]+(?:(["'])([\w./@][\w./@+-]*)\1|(~|~\/[\w./@+-]*|[\w./@][\w./@+-]*))[ \t]*(&&|\|\||;|\n)/
/** The signs with a `&` that put nothing in the background: any other `&` counts as one that does. Behind a backslash the first sign is a plain one, and the `&` stands on its own. */
const JOINS_OR_REDIRECTS = /(?<!\\)(?:&&|>&)/g
/** What may carry the first line of a command on into the next one: an open quote or group, a word that starts a compound command, an operator at the end. */
const GOES_ON = /["'(){}]|(?:^|[\s;&|!])(?:if|for|while|until)(?:\s|$)|[&|]\s*$/
/** A part of a line whose quotes say nothing about what the shell does with the rest: an escaped sign, or a text in which nothing but a variable is put in. A name is taken whole, so that there is one way only to read a text. */
const PLAIN_TEXT = /\\[^]|'[^']*'|"(?:[^"\\$`]|\\[^]|\$(?:\w+(?!\w)|\{\w+\}|[@*!?#$-]|(?=")))*"/g
/** The same, or the start of a text in which the shell reads signs otherwise. */
const TEXTS = new RegExp(`\\$["']|${PLAIN_TEXT.source}`, 'g')
/** A text of more lines, or a note: a quote in it opens nothing. */
const HAS_LOOSE_QUOTES = /<<|(?:^|[\s;&|()])#/
/** What is left where a quote is not told, or where the shell puts in the output of a command: that may be any name, also one that the line puts together. */
const PUTS_IN_UNTOLD = /["'`]|\$\(/
/** What the shell puts in with a sign behind it that makes the two one word: what is put in may lead to another folder. `$PWD/` and `$HOME/` tell where they lead. */
const JOINED = /\$\{(?!(?:PWD|HOME)\})[^}]*\}[^\s;|&<>):]|\$(?!(?:PWD|HOME)(?:[/\s;|&<>)]|$))(?:\w+(?!\w)|[@*!?#$-])[^\s;|&<>)]/
/** What gives a variable a value inside a word, works out what a variable holds as a sum or a text of the shell, or runs what a pattern holds. */
const WORKS_IN_A_WORD = /\$\{[^{}]*[=:@![]|\(\(|\$\[|\}[<>]|[^\s$<>(;&|]\(/
/** The names a shell has for a folder it was in before, and for the last word of the command before, and a tilde that something else than a name follows. */
const LEADS_BACK = /OLDPWD|dirstack|\$\{?_(?!\w)|(?<!\w)~["'\\]*[^\s\w/"'\\;|&)]|(?<!\w)~["'\\]*\d/i
const PLAIN_FOLDER = /^[\w./~][\w./~@+-]*$/
/** A name of one letter means nothing to a shell or a program. */
const SETS_ONE_LETTER = /^[A-Za-z]=/
/** The words of the shell that leave the command behind them in this shell. */
const IN_FRONT = new Set(['time', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '{'])
/** The words that end a compound command, alone or with where its output goes. */
const ENDS = new Set(['fi', 'done', '}'])

const always = (): boolean => true
const isLiteral = (word: string): boolean => !/[$`]/.test(word)
/** The forms of `printf` that take each word as a text, and those that take it as a number, which a shell may work out as a sum. */
const PRINTS_TEXT = /^(?!-)(?:[^%$`]|%%|%[-.\d]*[bcqs])*$/
const PRINTS_NUMBERS = /^(?:[^%$`]|%%|%[-+ .\d]*[bcqsdiouxXeEfgG])*$/
const isNumber = (word: string): boolean => /^\d+$/.test(word)
const SED_PRINTS = /^(?:(?:\d+|\$|\/[^/\\]*\/)(?:,(?:\d+|\$|\/[^/\\]*\/))?[pdq](?:[;\s]+|$))+$/
const GIT_READS = new Set(['show', 'log', 'diff', 'rev-parse', 'merge-base', 'cat-file', 'ls-tree', 'status'])
/** The options of `git blame` that name no file: git looks for a file that an option names from the top of the repository. */
const BLAMES_ONLY = /^(?!-)|^-(?:[beflnpstw]+|[CM]\d*|L.*)$|^--(?:porcelain|line-porcelain|(?:date|since)=.*)?$/
/** The words of `git ls-files` that name no file with patterns. */
const LISTS_ONLY = /^(?!-)|^-[cdmosuz]+$|^--(?:exclude-standard|others|cached|deleted|modified|stage|unmerged|full-name|error-unmatch)?$/
/** A word of `git fetch` that is an option, a name or an address, and no path. */
const FETCHES_BY_NAME = /^(?:--?(?!-?u)[\w-]+(?:=[\w:-]+)?|\+?\w(?:[\w/-]|\.(?=\w))*(?::\w(?:[\w/-]|\.(?=\w))*)?|(?:https|ssh):\/\/[\w@.:/-]+|[\w.-]+@[\w.-]+:[\w./-]+)$/

/** Whether a command of git reads, and names no file that git looks for from another folder than the one the shell is in. */
function gitReads([command = '', ...told]: readonly string[]): boolean {
  const allowed = new Map([['blame', BLAMES_ONLY], ['ls-files', LISTS_ONLY], ['fetch', FETCHES_BY_NAME]]).get(command)
  return allowed === undefined ? GIT_READS.has(command) : told.every((word) => isLiteral(word) && allowed.test(word))
}

function sedPrints(words: readonly string[]): boolean {
  const [script = '', ...files] = words.filter((word) => !/^-[nEr]+$/.test(word))
  return SED_PRINTS.test(script) && files.every((file) => isLiteral(file) && !file.startsWith('-'))
}

/** Whether no word is a long option: some of these start a program, or name a file that lists the ones to read. */
const hasNoLongOption = (words: readonly string[]): boolean => words.every((word) => isLiteral(word) && !word.startsWith('--'))

/**
 * The programs that work in the folder they are started in and nowhere else, with what each may be told: behind them every folder is where it was, no name leads elsewhere than before,
 * and no other program was started.
 */
const LEAVES_ALL_IN_PLACE: ReadonlyMap<string, (words: readonly string[]) => boolean> = new Map([
  ...['ls', 'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'cut', 'tr', 'diff', 'echo', 'pwd', 'true', 'false', 'sleep'].map((name) => [name, always] as const),
  ['exit', (words) => words.every((word) => isNumber(word) || word === '$?')],
  ['cd', ([folder = '~', ...more]) => more.length === 0 && PLAIN_FOLDER.test(folder)],
  ['find', (words) => words.every((word) => isLiteral(word) && !/^-(?:exec|ok|delete|files0)/.test(word))],
  ['git', gitReads],
  ['printf', ([form = '', ...given]) => PRINTS_TEXT.test(form) || (PRINTS_NUMBERS.test(form) && given.every(isNumber))],
  ['rg', (words) => words.every((word) => isLiteral(word) && !/^--(?:pre|hostname-bin)/.test(word))],
  ['sed', sedPrints],
  ['sort', hasNoLongOption],
  ['wc', hasNoLongOption],
  ['wait', (words) => words.every((word) => isNumber(word) || word === '$!')],
])

/** Whether the shell itself starts a program of the table, by its name or from a folder of the system, or only goes through a compound command or sets a name of one letter. */
function leavesAllInPlace({ words, definesFunction }: PlacedCommand): boolean {
  const [first = '', name = '', next = 'in'] = words
  // zsh takes each name in front of the `in`.
  if (ENDS.has(first) || (first === 'for' && /^[A-Za-z]$/.test(name) && next === 'in')) return true
  const own = effective(words)
  const front = words.slice(0, words.length - own.length)
  if (definesFunction === true || !front.every((word) => IN_FRONT.has(word) || SETS_ONE_LETTER.test(word))) return false
  const [program, ...told] = own
  return program === undefined || LEAVES_ALL_IN_PLACE.get(program.replace(/^(?:\/usr)?\/bin\//, ''))?.(told) === true
}

/** Whether a variable stands behind a way up in the same word: the two together may lead higher than the line shows. */
const goesUpToAValue = (source: string): boolean =>
  source.replace(/["'\\]/g, '').split(/[\s;|&<>]/).some((word) => word.includes('..') && word.includes('$', word.indexOf('..')))

/** Whether no word of a line does more than name something. */
function onlyNames(source: string): boolean {
  // A carriage return is a letter to a shell: the name it stands at is another one than it seems.
  if (source.includes('\r') || HAS_LOOSE_QUOTES.test(source) || LEADS_BACK.test(source) || goesUpToAValue(source)) return false
  const bare = source.replace(TEXTS, (text) => (text.startsWith('$') ? '"' : 'x'))
  // A text is left as it is without its quotes, for what the shell puts in it.
  const shown = source.replace(PLAIN_TEXT, (text) => (text.startsWith('"') ? text.slice(1, -1).replace(/\\[^]/g, '%') : '%'))
  return !PUTS_IN_UNTOLD.test(bare) && !WORKS_IN_A_WORD.test(bare) && !JOINED.test(shown)
}

const mayBeInTheBackground = (text: string): boolean => text.replace(JOINS_OR_REDIRECTS, ' ').includes('&')

/** Whether the `cd` that starts the line runs in the shell that runs the rest: a `&` behind it puts the whole list it is in, with the `cd`, in the background. */
function isInThisShell(source: string, joint: string): boolean {
  if (joint === ';' || !mayBeInTheBackground(source)) return true
  const [first = ''] = source.trimStart().split('\n')
  return !mayBeInTheBackground(first) && !first.includes('\\') && !GOES_ON.test(first.replace(/'[^']*'|"[^"$`]*"/g, 'x'))
}

/** The trees where a name can stand for another folder in each process that looks: what is seen here is not what the shell goes to. */
const PER_PROCESS = /^\/(?:proc|dev)(?:\/|$)/
/** The most links that are followed on the way to a folder. */
const MOST_LINKS = 40

/**
 * Whether the way to a folder goes through such a place: by the name as it is written, by what a link on the way stands for, or by the name at the end. A way up is taken from
 * where the links lead, as the disk does. Throws where a name on the way cannot be looked at.
 */
export function goesByPerProcess(folder: string): boolean {
  let at = '/'
  let parts: readonly string[] = folder.split('/')
  let links = 0
  while (parts.length > 0) {
    const [part = '', ...rest] = parts
    parts = rest
    const next = join(at, part)
    if (PER_PROCESS.test(next)) return true
    if (!lstatSync(next).isSymbolicLink()) {
      at = next
      continue
    }
    links += 1
    if (links > MOST_LINKS) return true
    const to = readlinkSync(next)
    if (to.startsWith('/')) at = '/'
    parts = [...to.split('/'), ...rest]
  }
  return false
}

/**
 * The names a program may read a folder under: as it is written and, where a link leads to it, as the disk has it. Null where a `cd` to it may fail as the disk is now: it is not
 * there, cannot be entered, or where it leads cannot be told, as where the way to it is not the same for every process.
 */
function namesOf(folder: string): readonly string[] | null {
  try {
    if (goesByPerProcess(folder)) return null
    const real = realpathSync(folder)
    accessSync(folder, constants.X_OK)
    opendirSync(folder).closeSync()
    return real === folder ? [folder] : [folder, real]
  } catch {
    return null
  }
}

/** Whether a `cd` to a folder goes well as the disk is now, with no link that leads to it. */
const canBeEntered = (folder: string): boolean => namesOf(folder)?.length === 1

/** Whether each later `cd` names a folder that is there: a shell can be told to take a name that is no folder for that of a variable. */
function goesToFolders(commands: readonly PlacedCommand[], start: string): boolean {
  const later = commands.map(({ words }) => effective(words)).filter(([name]) => name === 'cd').slice(1).map(([, folder = '~']) => folder.replace(/^~/, () => homedir()))
  return later.every((_, at) => canBeEntered(resolve(start, ...later.slice(0, at + 1))))
}

/**
 * A line through a link is judged three times over, from the folder of the session and by both names, and that has to end well within the time for a call. Its length and the signs
 * of file name patterns, which take long to judge, are what that time grows with.
 */
const MOST_LINKED_LENGTH = 2000
const MOST_LINKED_PATTERN_SIGNS = 20
const isShortToJudge = (source: string): boolean => source.length <= MOST_LINKED_LENGTH && (source.match(/[*?[{]/g)?.length ?? 0) <= MOST_LINKED_PATTERN_SIGNS

/**
 * The names of the folder that the first command of a line surely moves the shell to, or null where that cannot be told. No program of the line moves, removes or links a folder, so
 * each is where it is seen here. Through a link the shell keeps the written name and a program reads from the real one: a way up or a second `cd` would lead elsewhere by each, so
 * neither stands in such a line.
 */
function surelyMovedTo(source: string, commands: readonly PlacedCommand[], cwd: string): readonly string[] | null {
  const [, , quoted, plain, joint] = STARTS_WITH_A_MOVE.exec(source) ?? []
  const target = quoted ?? plain
  if (target === undefined || joint === undefined || commands[0]?.words[1] !== target) return null
  if (!isInThisShell(source, joint) || !commands.every(leavesAllInPlace) || !onlyNames(source)) return null
  // A `cd` looks for a name in the folders of CDPATH first.
  const moves = commands.map(({ words }) => effective(words)).filter(([name]) => name === 'cd')
  if (process.env.CDPATH !== undefined && moves.some(([, folder = '~']) => !/^(?:[/~]|\.\.?(?:\/|$))/.test(folder))) return null
  const path = target.replace(/^~/, () => homedir())
  const folder = resolve(cwd, path)
  const names = resolved(cwd, path) === folder ? namesOf(folder) : null
  if (names === null) return null
  if (names.length > 1) return isShortToJudge(source) && moves.length === 1 && !path.split('/').includes('..') ? names : null
  return goesToFolders(commands, folder) ? names : null
}

/** Judges the commands of a line from a folder. */
type Judge = (commands: readonly PlacedCommand[], cwd: string | null) => string | null

/**
 * The reason a line is refused, judged from the folder of the session. Where its first command surely moves it to another one, and every program in it works where the shell is, it is
 * judged from that one instead: by each of its names, and refused by either.
 */
export function fromSureFolder(source: string, commands: readonly PlacedCommand[], cwd: string | null, judge: Judge): string | null {
  const reason = judge(commands, cwd)
  const names = reason === null || cwd === null ? null : surelyMovedTo(source, commands, cwd)
  if (names === null) return reason
  for (const folder of names) {
    const found = judge([{ ...(commands[0] as PlacedCommand), words: ['cd', folder] }, ...commands.slice(1)], folder)
    if (found !== null) return found
  }
  return null
}
