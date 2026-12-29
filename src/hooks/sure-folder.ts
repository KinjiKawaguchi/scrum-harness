import { accessSync, constants, opendirSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { effective } from './command-reach.ts'
import { resolved } from './folder-paths.ts'
import type { PlacedCommand } from './folder-shorthands.ts'
import { canonical } from './real-paths.ts'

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

/** Whether a `cd` to a folder goes well as the disk is now: it is there, no link leads to it, and it can be entered. */
function canBeEntered(folder: string): boolean {
  if (canonical(folder) !== folder) return false
  try {
    accessSync(folder, constants.X_OK)
    opendirSync(folder).closeSync()
    return true
  } catch {
    return false
  }
}

/** Whether each later `cd` names a folder that is there: a shell can be told to take a name that is no folder for that of a variable. */
function goesToFolders(commands: readonly PlacedCommand[], start: string): boolean {
  const later = commands.map(({ words }) => effective(words)).filter(([name]) => name === 'cd').slice(1).map(([, folder = '~']) => folder.replace(/^~/, () => homedir()))
  return later.every((_, at) => canBeEntered(resolve(start, ...later.slice(0, at + 1))))
}

/** The folder that the first command of a line surely moves the shell to, or null where that cannot be told. No program of the line moves, removes or links a folder, so each is where it is seen here. */
function surelyMovedTo(source: string, commands: readonly PlacedCommand[], cwd: string): string | null {
  const [, , quoted, plain, joint] = STARTS_WITH_A_MOVE.exec(source) ?? []
  const target = quoted ?? plain
  if (target === undefined || joint === undefined || commands[0]?.words[1] !== target) return null
  if (!isInThisShell(source, joint) || !commands.every(leavesAllInPlace) || !onlyNames(source)) return null
  // A `cd` looks for a name in the folders of CDPATH first.
  if (process.env.CDPATH !== undefined && commands.map(({ words }) => effective(words)).some(([name, folder = '~']) => name === 'cd' && !/^(?:[/~]|\.\.?(?:\/|$))/.test(folder))) return null
  const path = target.replace(/^~/, () => homedir())
  const folder = resolve(cwd, path)
  return resolved(cwd, path) === folder && canBeEntered(folder) && goesToFolders(commands, folder) ? folder : null
}

/** Judges the commands of a line from a folder. */
type Judge = (commands: readonly PlacedCommand[], cwd: string | null) => string | null

/**
 * The reason a line is refused, judged from the folder of the session. Where its first command surely moves it to another one, and every program in it works where the shell is, it is
 * judged from that one instead.
 */
export function fromSureFolder(source: string, commands: readonly PlacedCommand[], cwd: string | null, judge: Judge): string | null {
  const reason = judge(commands, cwd)
  const folder = reason === null || cwd === null ? null : surelyMovedTo(source, commands, cwd)
  return folder === null ? reason : judge([{ ...(commands[0] as PlacedCommand), words: ['cd', folder] }, ...commands.slice(1)], folder)
}
