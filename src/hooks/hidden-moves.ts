import { allCommands, effective, isInterpreter } from './command-reach.ts'
import { nameOf } from './disk-names.ts'
import { checkTime } from './judging-time.ts'
import { isOnlySet, maySetAKind } from './only-set.ts'
import type { SimpleCommand } from './shell-words.ts'
import { bracesExpanded } from './spelled-names.ts'

/**
 * The places of a line where a shell changes its folder and the reader of commands shows no command for it: by the other name that zsh has for `cd`, behind the words of a short form, right
 * behind a brace, and in a text that the shell keeps and runs later. Each is given to the guard as a command of its own. Where no word of the line shows the folder at all, the line is
 * said to move unseen.
 */

/** The commands that change the folder. `chdir` is the `cd` of zsh by another name; `popd` goes back to a folder the line has been in, which is judged already. */
const MOVERS = new Set(['cd', 'chdir', 'pushd'])
/** The commands that run a file in this shell, or load a function from one. */
const RUNS_A_FILE = new Set(['source', '.', 'autoload'])
/** The words that may stand in front of a command that the shell itself runs, where the reader takes them and the command for one. */
const IN_FRONT = new Set(['-', 'for', 'while', 'until', 'repeat', 'if', 'function', 'nocorrect', 'noglob'])
/** A change of folder in a text, with what it is given. */
const MOVES_IN_TEXT = /(?<![\w./-])(cd|chdir|pushd|popd)(?![\w./-])([^;&|\n\\:"'`)]*)/g
/** A file that a text runs in this shell. */
const FILE_IN_TEXT = /(?:^|[;&|\n{(:='"])\s*(?:\.|source|autoload)\s+[^\s;]/
/** A function that a line sets as an entry of zsh's list of them, and its list of aliases. */
const FUNCTION_LIST = /(?:^|\W)functions\[/
const ALIAS_LIST = /^s?aliases(?:\[|\+?=)/
/** The commands of the shell itself that keep or run a text they are given. */
const KEEPS_A_TEXT = new Set(['alias', 'emulate', 'mapfile', 'readarray', 'set', 'trap', 'zstyle'])

/** A word without the brace that zsh takes for the start of a group. */
const withoutOpening = (word: string): string => word.replace(/^[{(]+/, '')
const isEnding = (word: string): boolean => word.endsWith('}') && !word.includes('{')
const commandName = (words: readonly string[]): string => nameOf(withoutOpening(effective(words)[0] ?? ''))
const isSubstituted = ({ scope }: SimpleCommand): boolean => scope?.some((one) => /[sb]$/.test(one)) === true
const isInGroup = ({ scope }: SimpleCommand): boolean => scope?.at(-1)?.endsWith('g') === true

/** A folder that the line does not show: what the last command was given. */
const NOT_SHOWN = '$_'
const isMover = (word: string): boolean => MOVERS.has(nameOf(withoutOpening(word)))

/** The change of folder that starts at a word: the words up to the end of its group, or to the next one. No word is in two of them, so that a line of many takes no longer than its length. */
function moveFrom(given: readonly string[], from = 0): readonly string[] {
  checkTime()
  let end = from + 1
  while (end < given.length && !isEnding(given[end] as string) && !isMover(given[end] as string)) end += 1
  const last = end < given.length && isEnding(given[end] as string) ? [(given[end] as string).replace(/\}+$/, '')] : []
  const all = [...given.slice(from, end), ...last].filter((word) => word !== '')
  const name = nameOf(withoutOpening(all[0] ?? ''))
  return [name === 'chdir' ? 'cd' : name, ...all.slice(1)]
}

/** The longest word whose braces are opened as the shell does it: a longer one is only cut at them. */
const LONGEST_WORD = 1000
/** The words of a command as they are once the shell has opened their braces, where that gives a change of folder: the same words otherwise. */
function withBracesOpen(words: readonly string[]): readonly string[] {
  if (!words.some((word) => word.includes('{'))) return words
  const opened = words.flatMap((word) => {
    checkTime()
    return word.length > LONGEST_WORD ? word.split(/[{},]/) : bracesExpanded(word)
  }).map((word) => (isEnding(word) ? word.replace(/\}+$/, '') : word)).filter((word) => word !== '')
  return opened.some(isMover) ? opened : words
}

/** The places of the words of one command where the shell may start a command. */
function startsIn(words: readonly string[]): readonly number[] {
  const first = words.length - effective(words).length
  // The word may stand behind others that the reader takes: `then noglob cd ..`, `! repeat 2 cd ..`.
  const inFront = words.slice(0, first + 1).map(withoutOpening).find((word) => IN_FRONT.has(word))
  const isBehind = inFront !== undefined || words.slice(0, first + 1).some((word) => /^[{($]/.test(word))
  // What follows `in` is a list of words up to the `do`.
  const from = inFront === 'for' && words.includes('in') ? words.indexOf('do') : 0
  return words.flatMap((_, index) => (index === first || (isBehind && from !== -1 && index >= from) ? [index] : []))
}

/** The changes of folder in the words of one command that the guard does not take from it by itself. */
function movesIn(words: readonly string[], isCalled: boolean): readonly (readonly string[])[] {
  const own = effective(words)
  const isShown = ['cd', 'pushd', 'popd'].includes(nameOf(own[0] ?? '')) && !own.some(isEnding)
  // What a function is given may be a command that it runs.
  const starts = isCalled ? words.map((_, index) => index) : startsIn(words)
  return starts.filter((index) => isMover(words[index] as string) && !(isShown && index >= words.length - own.length)).map((index) => moveFrom(words, index))
}

/** The commands that only show the text of a variable, or pass it on as a message. */
const SHOWS_A_TEXT = new Set(['echo', 'gh', 'git', 'printf'])
/** Whether a line may run the text of a variable: something other than those is given one. */
const mayRunAValue = (commands: readonly SimpleCommand[]): boolean => commands.some(({ words }) => !SHOWS_A_TEXT.has(commandName(words)) && words.some((word) => word.includes('$')))

/** A word that a command follows, where the reader has the words of a short form in one command. */
const BEFORE_A_COMMAND = /^(?:\{?(?:!|-|always|builtin|command|do|else|eval|if|nocorrect|noglob|then|time|until|while|\w+(?:\[[^\]]*\])?\+?=.*)|\{+|\}|\]\])$/s
/** Whether a line runs the value of a variable as a command: whatever text it holds may have become that value. What a command is given (`if [ -n "$x" ]`) is not run. */
const runsAValue = (commands: readonly SimpleCommand[]): boolean => {
  const isAnyKind = maySetAKind(commands)
  return commands.some(({ words }) => {
    const first = words.length - effective(words).length
    return startsIn(words).some((index) => words[index]?.includes('$') === true && (isAnyKind || !isOnlySet(words, index)) && (index === first || BEFORE_A_COMMAND.test(words[index - 1] ?? '') || withoutOpening(words[index - 2] ?? '') === 'repeat'))
  })
}

/** The texts that an `eval` runs in a place where the reader has it among the words of another command. */
const textsRun = (words: readonly string[]): readonly string[] => startsIn(words).filter((index) => withoutOpening(words[index] as string) === 'eval' && !(words[index] === 'eval' && index === words.length - effective(words).length)).map((index) => words.slice(index + 1).join(' '))

/** The texts that a command keeps for the shell to run. */
function textsKept(command: SimpleCommand, isValueRun: boolean): readonly string[] {
  const { words, inputs, heredocs } = command
  const name = commandName(words)
  const isKept = (name === '' && isValueRun) || KEEPS_A_TEXT.has(name) || words.some((word) => FUNCTION_LIST.test(word))
  // `read` keeps what stands on its input.
  const given = name === 'read' ? [...(inputs ?? []), ...(heredocs ?? [])] : []
  return [...given, ...words.filter((word) => isKept || (isInGroup(command) && /\s/.test(word)))]
}

/** The changes of folder in a text. */
const movesInText = (text: string): readonly (readonly string[])[] =>
  [...text.matchAll(MOVES_IN_TEXT)].map(([, mover, rest]) => moveFrom([mover as string, ...(rest as string).split(/\s+/).filter((one) => one !== '')]))

/** The commands that an alias stands for, which run where the shell is when its name is read. */
const commandsOfAlias = ({ words }: SimpleCommand): readonly SimpleCommand[] =>
  (commandName(words) === 'alias' ? words.slice(1) : words.filter((word) => ALIAS_LIST.test(word))).filter((word) => /=.*\s/s.test(word)).flatMap((word) => allCommands(word.slice(word.indexOf('=') + 1)))

/**
 * The commands of a line with each hidden change of folder behind the command it stands in, and with what an alias stands for at the end, after every folder the line leads to. A command
 * that keeps a text with a change of folder is said to define a function: its parts run where they are called, and the folder is not known.
 */
export function withMovesShown<T extends SimpleCommand>(commands: readonly T[]): readonly T[] {
  const isValueRun = mayRunAValue(commands)
  const hasFunction = commands.some((command) => command.definesFunction === true)
  const isRun = runsAValue(commands)
  const shown = commands.flatMap((command, at): readonly T[] => {
    // The reader gives the words of a list a scope of their own, and they are kept for the shell around it.
    const isList = isInGroup(command) && (commands[at - 1]?.words.at(-1) ?? '').endsWith('=')
    const words = withBracesOpen(command.words)
    // Any command but a change of folder itself may keep its words, or what stands on its input, for later, or print them.
    const texts = isRun && !isMover(commandName(words)) ? [...words, ...(command.inputs ?? []), ...(command.heredocs ?? [])] : [...textsKept(command, isValueRun), ...textsRun(words)]
    // `set` keeps its words as a list as well, for `$@` or for an array of zsh.
    const inList = isList || commandName(words) === 'set' ? words.flatMap((word, index) => (isMover(word) ? [moveFrom(words, index)] : [])) : []
    const kept = [...texts.flatMap(movesInText), ...inList]
    // What is kept may be run with another folder behind it than the one it was kept with.
    const later = isRun && kept.length > 0 ? [['cd', NOT_SHOWN]] : []
    const alone = (words: readonly string[]): T => ({ ...command, words, redirects: [], inputs: [], expanding: undefined, filled: undefined, heredocs: undefined })
    const own = kept.length > 0 ? { ...command, definesFunction: true as const } : command
    return [own, ...[...(words === command.words ? [] : [words]), ...movesIn(words, hasFunction && !isList), ...kept, ...later].map(alone)]
  })
  return [...shown, ...commands.flatMap((command) => commandsOfAlias(command).map((one): T => ({ ...command, ...one, scope: [] })))]
}

/** The option of a shell by which `cd name` goes to the folder that the variable of that name holds. */
const BY_A_NAME = /^cdable_?vars$/i
/** The variables that say where a `cd` goes back to or looks. */
const SETS_THE_WAY = /^(?:(?:OLDPWD|CDPATH|cdpath|dirstack)\+?=|HOME=(?![/~$"]))/
/** Whether braces or a pattern may make a way up of a folder. Any other pattern is followed on the disk. */
const mayGoUp = (word: string): boolean => !/^[/~]/.test(word) && ((word.includes('.') && /[{(]/.test(word)) || word.split('/').some((part) => part.startsWith('.') && /[[*?]/.test(part)))
/** What a value starts with that leads to the same folder wherever the shell is. */
const IS_ANCHORED = /^["']?(?:\/|~(?:\/|$))/
/** The programs that print a text they are given, which may be a command or a folder, the ones that print a part of what they read, and the ones that print where the shell is. */
const PRINTERS = new Set(['echo', 'printf', 'print', 'cat', 'base64', 'xxd'])
const FILTERS = new Set(['head', 'tail', 'sed', 'tr', 'cut', 'rev', 'awk', 'grep', 'sort', 'uniq', 'paste', 'fold', 'tee', 'dd', 'strings', 'less', 'more', 'comm', 'diff', 'm4'])
const PRINTS_THE_FOLDER = new Set(['pwd', 'realpath', 'readlink'])

/** Whether a substitution of the line may give a text that the line does not show: one that is put together, or read from a file. A filter behind another command gives what that one does. */
const givesAText = (commands: readonly SimpleCommand[]): boolean =>
  commands.some((command, at) => {
    const name = commandName(command.words)
    if (!isSubstituted(command)) return false
    return name === '' || PRINTERS.has(name) || isInterpreter(name) || (FILTERS.has(name) && commands[at - 1]?.scope?.join('/') !== command.scope?.join('/'))
  })
/** Whether a substitution of the line may give a folder told from where the shell is. */
const givesAWay = (commands: readonly SimpleCommand[]): boolean =>
  givesAText(commands) || commands.some((command) => isSubstituted(command) && (PRINTS_THE_FOLDER.has(commandName(command.words)) || command.words.some((word) => /PWD|\.\./.test(word))))

/** The values that a line gives a variable; null where it is given none. */
function valuesOf(name: string, commands: readonly SimpleCommand[]): readonly string[] | null {
  const found = commands.flatMap(({ words }) => {
    if (words[0] === 'for' && words[1] === name && words[2] === 'in') return words.slice(3)
    return words.filter((word) => word.startsWith(`${name}=`)).map((word) => word.slice(name.length + 1))
  })
  return found.length === 0 ? null : found
}

/** The commands that give a variable a value from their input. */
const READS_A_VALUE = new Set(['read', 'mapfile', 'readarray'])
/** The words that start a loop over the values of a variable. */
const LOOPS = new Set(['for', 'foreach', 'select'])
/** Whether a command gives a variable a value that its words do not show beside the name: from its input, from a list that stands elsewhere, or by a name that is itself in a variable. */
function isGivenUnseen(name: string, words: readonly string[]): boolean {
  if (LOOPS.has(words[0] ?? '')) return words.includes(name, 1) && words[2] !== 'in'
  const command = commandName(words)
  if (READS_A_VALUE.has(command)) return words.some((word) => word === name || word.startsWith('$'))
  if (command === 'zstyle') return words.includes(name, 1)
  if (command === 'printf') return words[words.indexOf('-v') + 1]?.startsWith('$') === true
  return ['typeset', 'declare', 'local'].includes(command) && words.some((word) => /^(?:-\w*n|\$\S*=)/.test(word))
}
/** The most variables that are followed from one to the next. */
const MOST_STEPS = 100

/**
 * Whether a folder is worked out as the line runs, from where the shell is or from what the line does not show. A name in capitals that the line does not set is one of the environment, and
 * `0` the path of the script. `isCut` says that a part of the folder is taken off on the way to the `cd`, which makes a relative one lead up,
 * and `isWhole` that nothing is put behind it.
 */
function isWorkedOut(folder: string, commands: readonly SimpleCommand[], isCut = false, isWhole = true, seen: ReadonlySet<string> = new Set()): boolean {
  checkTime()
  // zsh reads the name behind a tilde as one that the line has given a folder.
  const named = /^~([A-Za-z_]\w*)/.exec(folder)?.[1]
  if (named !== undefined) return (valuesOf(named, commands) ?? []).some((value) => !IS_ANCHORED.test(value))
  if (IS_ANCHORED.test(folder)) return false
  if (!/[$`]/.test(folder)) return isCut
  // The folder the shell was in, kept to go back to, is one that the line is judged in.
  if (folder === '$()' && isWhole && !isCut && commands.filter(isSubstituted).every(({ words }) => words.join(' ') === 'pwd')) return false
  if (folder.includes('$()')) return givesAWay(commands)
  const variable = /\$\{?(\w+)(.?)/.exec(folder)
  // The shell sets these two itself, from its input or from what it was given.
  if (variable === null || ['REPLY', 'OPTARG'].includes(variable[1] as string) || seen.size > MOST_STEPS) return true
  const name = variable[1] as string
  const isCutHere = isCut || (folder.includes('${') && variable[2] !== '}')
  if (name === 'PWD') return !/^\$(?:PWD|\{PWD\})(?:\/|$)/.test(folder)
  if (commands.some(({ words }) => isGivenUnseen(name, words))) return true
  const values = valuesOf(name, commands)
  if (values === null) return !/^(?:0|[A-Z][A-Z_]*)$/.test(name)
  if (/^\d/.test(name)) return true
  const isWholeHere = isWhole && /^\$(?:\w+|\{\w+\})$/.test(folder)
  const step = `${name} ${isCutHere} ${isWholeHere}`
  return !seen.has(step) && values.some((value) => isWorkedOut(value, commands, isCutHere, isWholeHere, new Set([...seen, step])))
}

/** Whether a word is where the shell runs a file: `.` is a folder too, so it counts only at the start of a command. */
function runsAFile(words: readonly string[], index: number, first: number): boolean {
  if (!RUNS_A_FILE.has(nameOf(withoutOpening(words[index] as string)))) return false
  const before = words[index - 1] ?? ''
  return index === first || IN_FRONT.has(before) || /^(?:do|\]\])$/.test(before) || words[index - 2] === 'repeat'
}

/** Whether one command runs a file in this shell, or a line that is put together as it runs. */
function runsUnseen(command: SimpleCommand): boolean {
  const { words } = command
  const name = commandName(words)
  const first = words.length - effective(words).length
  if (startsIn(words).some((index) => runsAFile(words, index, first))) return true
  if (words.some((word) => FUNCTION_LIST.test(word) && word.includes('$')) || textsKept(command, true).some((text) => FILE_IN_TEXT.test(text))) return true
  // An option of the commands that name functions loads one from a file.
  return ['functions', 'typeset', 'declare'].includes(name) && words.some((word) => (name === 'functions' ? /^-\w*[uU]/ : /^-(?=\w*f)\w*[uU]/).test(word))
}

/** Whether a line can move the shell to a folder that no word of it shows. */
export function movesUnseen(commands: readonly SimpleCommand[]): boolean {
  const holds = (pattern: RegExp): boolean => commands.some(({ words }) => words.some((word) => pattern.test(word)))
  if (commands.some(runsUnseen) || holds(BY_A_NAME)) return true
  if (commands.some(({ words }) => effective(words)[0] === '$()') && givesAText(commands)) return true
  // A function may be given the `cd` alone, and the folder by its own words.
  if (commands.some(({ definesFunction }) => definesFunction === true) && commands.some(({ words }) => words.length > 1 && MOVERS.has(words.at(-1) as string))) return true
  const names = new Set(commands.map(({ words }) => commandName(words)))
  if ((names.has('eval') || names.has('trap')) && (names.has('alias') || holds(ALIAS_LIST))) return true
  const moves = commands.map(({ words }) => effective(words)).filter((words) => isMover(words[0] ?? '') || words[0] === 'popd')
  const targets = moves.flatMap((words) => words.slice(1))
  return moves.length > 0 && (holds(SETS_THE_WAY) || targets.some((word) => mayGoUp(word) || isWorkedOut(word, commands)))
}

/** The folders above some folders, without the root. */
export const foldersAbove = (folders: readonly string[]): readonly string[] =>
  [...new Set(folders.flatMap((folder) => folder.split('/').map((_, at, all) => all.slice(0, at).join('/'))))].filter((folder) => folder !== '')
