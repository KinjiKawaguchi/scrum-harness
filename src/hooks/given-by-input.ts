import { basename } from 'node:path'
import { foldersItStartsIn } from './folder-paths.ts'
import { addressOptionsOf } from './curl-addresses.ts'
import { configsOf, fileOptionsOf, withValueApart } from './curl-settings.ts'
import { ARIA2C, YT_DLP } from './download-settings.ts'
import { nameOf } from './disk-names.ts'
import { fedAt } from './fed-input.ts'
import { linesOfEditor, runsCode } from './editor-lines.ts'
import { partsOfFind } from './find-tests.ts'
import { allCommands, effective, nonOptions, readsItsInput, SHELLS, unwrap, WRITES_LAST, xargsMarks } from './command-reach.ts'
import { checkTime, OutOfTime } from './judging-time.ts'
import { linesOfParallel, PARALLELS, readBy } from './parallel-lines.ts'
import { isInside, isPipedTo, pipeBefore } from './pipes.ts'
import { textsPrinted } from './shell-escapes.ts'
import { asFind, foldersSearched } from './search-operands.ts'
import type { SimpleCommand } from './shell-words.ts'
import { startsShellOnFedInput, startsShellOnInput } from './shell-starters.ts'
import { printedBy, shownByLine } from './shown-values.ts'
import { toolOf } from './tool-names.ts'
import { hasRunFiles, linesOfOptions, runFilesOf } from './tool-run-files.ts'
import { isTransferProgram, transferLines } from './transfer-lines.ts'
import { isExpect, linesTypedBy } from './typed-lines.ts'
import { executedIn, NAMES_SETTINGS, OPEN_NAMES, OWN_SETTINGS, settingsAsWords, settingsFilesOf, withOutputsKept } from './wget-settings.ts'
import { namedByAddress } from './wget-outputs.ts'

/**
 * The words that `xargs` gives to a command: it makes them from its input by rules of its own, which are not those of a shell. The line shows them where it shows what is printed into the
 * pipe, a here-string or a here-document. The command is then judged with them, as if they stood in the line. The lines that `parallel` makes of its input are judged in the same way.
 */

/** The commands that hand on what they read, and how many words they take in front of the files they read: with no file they read their input. */
const HANDS_ON: ReadonlyMap<string, number> = new Map([['cat', 0], ['tac', 0], ['sort', 0], ['uniq', 0], ['head', 0], ['tail', 0], ['cut', 0], ['tee', 9], ['tr', 9], ['sed', 1], ['grep', 1], ['awk', 1]])
const LISTS_ITS_FILES = /^-[A-Za-z]*[lL]|^--files-with(?:out)?-match/

/** The names of files that a command prints because they stand among its words: the folders of `find`, the files of `grep -l`. */
function namesPrinted(words: readonly string[]): readonly string[] {
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  if (name === 'find') {
    const end = rest.findIndex((word) => /^-(?![HLPEXdsx]+$)/.test(word))
    return nonOptions(end === -1 ? rest : rest.slice(0, end))
  }
  return /^(?:[ef]?grep|rg|ag)$/.test(name) && rest.some((word) => LISTS_ITS_FILES.test(word)) ? nonOptions(rest).slice(rest.some((word) => /^-[A-Za-z]*e/.test(word)) ? 0 : 1) : []
}

/** What a command puts into its output, as far as the line shows it. */
function textsOf(command: SimpleCommand): readonly string[] {
  checkTime()
  const words = effective(command.words)
  // `echo` prints a word that looks like an option as well.
  const whole = nameOf(words[0] ?? '') === 'echo' ? textsPrinted(words.slice(1).join(' ')) : []
  return [...whole, ...printedBy(command), ...(command.inputs ?? []), ...(command.heredocs ?? []), ...namesPrinted(words)]
}

/** Whether a command is sure to read a pipe, a text or a file: one of its own redirections counts before the pipe in front of it, and a device is not told. */
function isFed(commands: readonly SimpleCommand[], command: SimpleCommand): boolean {
  if (unwrap(command.words).wrappers.has('xargs')) return false
  if (command.inputs !== undefined) return !command.inputs.some((input) => input.startsWith('/dev/'))
  return command.heredocs !== undefined || commands.slice(0, commands.indexOf(command)).findLast((one) => !isInside(one, command))?.isPiped === true
}

/** Whether a search looks through its input and through no folder, as `rg` and `ag` do with an input where they name no folder and are not told to list the files of one. */
function isFilter(commands: readonly SimpleCommand[], command: SimpleCommand, name: string, rest: readonly string[]): boolean {
  if ((name !== 'rg' && name !== 'ag') || foldersSearched(name, rest)?.length !== 0) return false
  return !rest.some((word) => (name === 'rg' ? word === '--files' : /^-[A-Za-z]*g/.test(word))) && isFed(commands, command)
}

/** The same with the folders of a search, whose files another program may cut out of what it prints, for a program that takes them as its words: the working folder where the search names none. */
function textsWithFolders(commands: readonly SimpleCommand[], command: SimpleCommand): readonly string[] {
  const words = effective(command.words)
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  const folders = name === 'find' ? partsOfFind(rest).roots : isFilter(commands, command, name, rest) ? [] : (asFind(name, rest)?.roots ?? [])
  return [...textsOf(command), ...folders]
}

function mayReadOn(command: SimpleCommand): boolean {
  const words = effective(command.words)
  const own = HANDS_ON.get(toolOf(words[0] ?? ''))
  return own !== undefined && command.inputs === undefined && command.heredocs === undefined && nonOptions(words.slice(1)).length <= own
}

/** The texts that may stand on the input of the command at a place: of its own pipe, and of the whole line where the pipe is not told from the text (a group, a loop, a function, a shell in it, a file). */
export function inputOf(commands: readonly SimpleCommand[], at: number, textsOfLine: () => readonly string[], textsIn: (command: SimpleCommand) => readonly string[] = textsOf): readonly string[] {
  const command = commands[at] as SimpleCommand
  const { pipe, before } = pipeBefore(commands, at)
  const isCut = commands.some((one) => one.definesFunction === true) || commands[before]?.isPiped === true || pipe.length === 0 || mayReadOn(pipe.at(-1) as SimpleCommand)
  return isCut ? textsOfLine() : [command, ...pipe].flatMap(textsIn)
}

/** The words that `xargs` makes of a text: between blanks, with quotes taken off and each backslash taken out in front of any sign. */
export function wordsOfInput(text: string): readonly string[] {
  const words: string[] = []
  for (const [written] of text.matchAll(/(?:\\[\s\S]|"[^"]*"?|'[^']*'?|[^\s"'\\])+/g)) words.push(written.replace(/\\([\s\S])|"([^"]*)"?|'([^']*)'?/g, (_, one?: string, double?: string, single?: string) => one ?? double ?? single ?? ''))
  return words
}

/** The sign that an option of `xargs` names to stand between its words, or null. */
function delimiterOf(options: readonly string[]): string | null {
  for (const [at, word] of options.entries()) {
    const found = /^(?:-[A-Za-z0]*d|--delimiter=?)([\s\S]*)$/.exec(word)
    if (found !== null) return textsPrinted(found[1] === '' ? (options[at + 1] ?? '') : (found[1] as string)).find((one) => one.length === 1) ?? null
  }
  return null
}

/** Every way in which `xargs` may read a text: by its own rules, by blanks or lines alone (`-0`), and by the sign that it is told. */
function readingsOf(text: string, delimiter: string | null): readonly string[] {
  const lines = text.split(/\n|\\0+|\\x00/)
  return [...wordsOfInput(text), ...lines.map((line) => wordsOfInput(line).join(' ')), ...lines.map((line) => line.trim()), ...(delimiter === null ? [] : text.split(delimiter).map((one) => one.trim()))]
}

/** The command that `xargs` runs, once with all the words of its input, and once with each where it may be given them one by one. */
function givenTo<T extends SimpleCommand>(command: T, texts: readonly string[]): readonly T[] {
  const { rest } = unwrap(command.words)
  const options = command.words.slice(0, command.words.length - rest.length)
  const delimiter = delimiterOf(options)
  checkTime()
  const words = [...new Set(texts.flatMap((text) => readingsOf(text, delimiter)))]
  if (words.length === 0 || rest.length === 0) return []
  const marks = xargsMarks(options)
  const { goesOn } = command
  const behindGroup = goesOn === undefined ? [] : goesOn.read.words.flatMap(({ texts, groups }) => [...texts, ...groups])
  const isMarked = [...rest, ...behindGroup].some((word) => marks.some((mark) => word.includes(mark)))
  // What is written last, and what stands behind an option, is told by the place of the word.
  const isOneByOne = WRITES_LAST.has(toolOf(rest[0] ?? '')) || (rest.at(-1) ?? '').startsWith('-') || options.some((word) => /^-[A-Za-z0]*[nLls]|^--max/.test(word))
  const each = !isMarked && !isOneByOne ? [] : words.flatMap((one): readonly Pick<SimpleCommand, 'words' | 'goesOn'>[] => {
    checkTime()
    const put = (word: string): string => marks.reduce((all, mark) => all.replaceAll(mark, () => one), word)
    return [...(isOneByOne ? [{ words: [...command.words, one] }] : []), ...(isMarked ? [{ words: [...options, ...rest.map(put)], ...(goesOn === undefined ? {} : { goesOn: { ...goesOn, read: goesOn.read.changed(put) } }) }] : [])]
  })
  const isInPlaces = isMarked && !options.some((word) => /^-[A-Za-z0]*[nLl]|^--max/.test(word))
  const isBehind = (all: readonly string[]): boolean => isInPlaces && command.words.every((word, at) => all[at] === word)
  return [{ words: [...command.words, ...words] }, ...each].map((all) => ({ ...command, ...all, isGiven: true, ...(isBehind(all.words) ? { isGivenBehind: true as const } : {}) }))
}

/** The changes of folder that the options of a command stand for, in front of what it starts. */
const movesInFront = ({ words }: SimpleCommand): readonly SimpleCommand[] => foldersItStartsIn(words).map((folder) => ({ words: ['cd', folder], redirects: [] }))

/** The commands of the lines that `parallel` makes of its input, or of a file that the line writes. Where the line shows what its words stand for (`isShown`), those of its arguments as well. */
function madeByParallel<T extends SimpleCommand>(commands: readonly T[], at: number, textsOfLine: () => readonly string[], isShown: boolean): readonly T[] {
  const command = commands[at] as T
  const words = effective(command.words)
  const name = nameOf(words[0] ?? '')
  if (!PARALLELS.has(name) || command.isGiven === true) return []
  const { files, isInputRead } = readBy(name, words.slice(1))
  const isWritten = (file: string): boolean => commands.some((one) => one !== command && [...one.words, ...one.redirects].some((word) => basename(word) === basename(file)))
  // With no pipe in front of it, a text or a file of its own is all that it reads.
  const own = [...(command.inputs ?? []), ...(command.heredocs ?? [])]
  const isOwn = own.length > 0 && !isPipedTo(commands, at) && !own.some((text) => isWritten(text) || /^&|^\/dev\/|\(\)/.test(text))
  const texts = [...(!isInputRead ? [] : isOwn ? own : inputOf(commands, at, textsOfLine, (one) => textsWithFolders(commands, one))), ...(files.some(isWritten) ? textsOfLine() : [])]
  if (texts.length === 0 && !isShown) return []
  const alone = { ...command, filled: undefined, expanding: undefined, inputs: undefined, heredocs: undefined, isPiped: undefined, definesFunction: undefined }
  const lines = linesOfParallel(name, words.slice(1), texts)
  if (lines === null) throw new OutOfTime()
  return lines.flatMap((line) => withInputGiven(allCommands(line))).map((one) => ({ ...alone, ...one, scope: [...(command.scope ?? []), `${at}p`, ...(one.scope ?? [])], isGiven: true }))
}

/** The most text that a shell is given on its input and that is read as commands: more is not judged in the time a hook has. */
const MOST_SHELL_TEXT = 100_000

/** Whether the command at a place is a shell, or a program that starts one, that takes its commands from its input: no string to run and no script file. */
function readsCommandsFromInput(commands: readonly SimpleCommand[], at: number): boolean {
  const { rest, wrappers } = unwrap((commands[at] as SimpleCommand).words)
  if (SHELLS.has(toolOf(rest[0] ?? '')) && readsItsInput(rest.slice(1))) return true
  return startsShellOnFedInput(commands, at, rest, wrappers)
}

/**
 * What a shell that takes its commands from its input is given, as far as the line shows it: the text of a here-document or a here-string, what the commands of its pipe print, and what a
 * process substitution prints. Whether more may come than the line shows: a pipe with a command that prints no text of its own, a file or a process that is not told from the text.
 */
function shellInput(commands: readonly SimpleCommand[], at: number, textsOfLine: () => readonly string[]): { readonly texts: readonly string[]; readonly isUntold: boolean } {
  const own = [...((commands[at] as SimpleCommand).heredocs ?? []), ...((commands[at] as SimpleCommand).inputs ?? [])]
  const isProcess = own.includes('()')
  const isAlone = own.length > 0 && !isPipedTo(commands, at)
  const piped = isProcess ? textsOfLine() : isAlone ? [] : inputOf(commands, at, textsOfLine)
  // What is read from the pipe holds the texts of the command itself as well.
  const texts = [...new Set([...own, ...piped])].filter((text) => text !== '()')
  // A here-string and a file that is redirected into the shell are written alike: a word with no blank in it may be a file.
  const mayBeFile = ((commands[at] as SimpleCommand).inputs ?? []).some((text) => text !== '()' && !/\s/.test(text))
  const isOpaque = pipeBefore(commands, at).pipe.some((one) => textsOf(one).length === 0 && !HANDS_ON.has(toolOf(effective(one.words)[0] ?? '')))
  // A process that prints no text of its own, and a text that the shell expands when it runs it, is not told from the line.
  const isProcessOpaque = isProcess && commands.some((one) => /[sb]$/.test(one.scope?.at(-1) ?? '') && textsOf(one).length === 0)
  const isExpanded = texts.some((text) => /[$`]/.test(text))
  return { texts, isUntold: texts.length === 0 || mayBeFile || isOpaque || isProcessOpaque || isExpanded }
}

/** Whether the command at a place is an editor, `osascript`, `expect` or a transfer program whose code comes through a pipe or from a process. Code in a here-document or a here-string is read with its words. */
function readsCodeFromInput(commands: readonly SimpleCommand[], at: number): boolean {
  const command = commands[at] as SimpleCommand
  const words = effective(command.words)
  if (!runsCode(words[0] ?? '') && !isExpect(words) && !isTransferProgram(words[0] ?? '')) return false
  return command.inputs?.includes('()') === true || words.includes('()') || fedAt(commands, at).atAll || commands.slice(0, at).some((one) => one.isPiped === true)
}

/** The commands of the text that a shell is given on its input, as the commands of `sh -c` with that text are, or of the lines in the code that another program is given there. */
function runByShell<T extends SimpleCommand>(commands: readonly T[], at: number, textsOfLine: () => readonly string[]): readonly T[] {
  const command = commands[at] as T
  const isShell = readsCommandsFromInput(commands, at)
  if (command.isGiven === true || (!isShell && !readsCodeFromInput(commands, at))) return []
  const { texts: given } = shellInput(commands, at, textsOfLine)
  const words = effective(command.words)
  const texts = isShell ? given : [...linesTypedBy(words, given), ...linesOfEditor(words, given), ...transferLines(words[0] ?? '', given)]
  checkTime()
  if (texts.reduce((sum, text) => sum + text.length, 0) > MOST_SHELL_TEXT) throw new OutOfTime()
  const alone = { ...command, filled: undefined, expanding: undefined, inputs: undefined, heredocs: undefined, isPiped: undefined, definesFunction: undefined }
  return [...movesInFront(command), ...texts.flatMap((text) => withInputGiven(allCommands(text)))].map((one) => ({ ...alone, ...one, scope: [...(command.scope ?? []), `${at}i`, ...(one.scope ?? [])] }))
}

/** Whether a shell that takes its commands from its input may be given more than the line shows. */
export function hasUntoldShellInput(commands: readonly SimpleCommand[]): boolean {
  let texts: readonly string[] | null = null
  const textsOfLine = (): readonly string[] => (texts ??= [...new Set(commands.flatMap(textsOf))])
  return commands.some((command, at) => command.isGiven !== true && readsCommandsFromInput(commands, at) && shellInput(commands, at, textsOfLine).isUntold)
}

/** What a program that takes options from files of settings makes of its words: the files that they name, those that it reads without being told, and the options that they and the texts of its settings give, once for each way to read them. */
type SettingsReader = {
  readonly files: (words: readonly string[], commands: readonly SimpleCommand[]) => readonly string[]
  readonly own: readonly string[]
  readonly options: (words: readonly string[], texts: readonly string[], commands: readonly SimpleCommand[]) => readonly (readonly string[])[]
}

const OF_CURL: SettingsReader = {
  files: (words) => configsOf([...words, ...withValueApart(words)]),
  own: ['.curlrc', 'curlrc'],
  options: (words, texts, commands) => {
    const apart = withValueApart(words)
    const given = [...words, ...apart]
    const shown = shownByLine(commands)
    return [[...apart, ...fileOptionsOf(given, texts, shown), ...addressOptionsOf(given, texts, shown)]]
  },
}
const OF_WGET: SettingsReader = {
  // A variable names the file too, set in front of the program or by a command before it.
  files: (words, commands) => [...settingsFilesOf(words), ...commands.flatMap((one) => one.words.flatMap((word) => NAMES_SETTINGS.exec(word)?.[1] ?? []))],
  own: OWN_SETTINGS,
  options: (words, texts) => {
    const each = [...new Set([...executedIn(words), ...texts])].map(settingsAsWords).filter((settings) => settings.length > 0)
    // Which text holds the settings is not known: none counts, all do, and of several texts any may be one that the program does not read.
    const all = each.flat()
    const kept = withOutputsKept(all, words)
    const readings = [[], all, ...(each.length > 1 ? [kept, [...kept, ...OPEN_NAMES]] : [])]
    return readings.map((settings) => [...settings, ...namedByAddress([...settings, ...words])])
  },
}
const SETTINGS: ReadonlyMap<string, SettingsReader> = new Map([['aria2c', ARIA2C], ['curl', OF_CURL], ['wget', OF_WGET], ['yt-dlp', YT_DLP]])

/** The options that texts of the settings of a tool give its command, and those that its words stand for. */
export const optionsBySettings = (tool: string, words: readonly string[], texts: readonly string[], commands: readonly SimpleCommand[]): readonly (readonly string[])[] => SETTINGS.get(tool)?.options(words, texts, commands) ?? []

/**
 * The texts that the line shows for the files that a command reads: its input, the pipe in front of it, and all the texts of a line that writes one of them,
 * a file that the program reads without being told included.
 */
function textsShown(commands: readonly SimpleCommand[], at: number, files: readonly string[], alwaysRead: readonly string[], textsOfLine: () => readonly string[]): readonly string[] {
  const command = commands[at] as SimpleCommand
  const own = [...(command.inputs ?? []), ...(command.heredocs ?? [])]
  const isInputRead = files.some((file) => file === '-' || /^\/dev\/(?:stdin|fd\/\d+)$/.test(file))
  // The settings may stand in a file that is redirected into the program, or that the pipe in front of it reads. zsh reads a pipe along with an input that is redirected.
  const pipe = isInputRead ? pipeBefore(commands, at).pipe : []
  const fed = [...(isInputRead ? own : []), ...pipe.flatMap((one) => [...one.words.slice(1), ...(one.inputs ?? [])])]
  const isWrittenBeside = (file: string, besides: readonly SimpleCommand[]): boolean => commands.some((one) => one !== command && !besides.includes(one) && [...one.words, ...one.redirects].some((word) => basename(word) === basename(file)))
  const isWritten = [...files, ...alwaysRead].some((file) => file.includes('()') || isWrittenBeside(file, [])) || fed.some((file) => isWrittenBeside(file, pipe))
  // Another descriptor than 0 (`/dev/fd/3`) may have been opened by a command in front, and `<&p` of zsh is the output of a coprocess, which the reader gives as `p`.
  const isOther = files.some((file) => /^\/dev\/fd\/0*[1-9]/.test(file))
  return [...(!isInputRead ? [] : own.length > 0 && !own.some((text) => text === '()' || text === 'p') && !isPipedTo(commands, at) && !isOther ? own : inputOf(commands, at, textsOfLine)), ...(isWritten ? textsOfLine() : [])]
}

/**
 * The line shows the settings of such a program where they are its input or a file that the line writes. The command is then judged once more with
 * the options that the settings give and those that its words stand for, as if they stood in the line.
 */
function givenBySettings<T extends SimpleCommand>(commands: readonly T[], at: number, textsOfLine: () => readonly string[]): readonly T[] {
  const command = commands[at] as T
  const words = effective(command.words)
  const reader = SETTINGS.get(toolOf(words[0] ?? ''))
  if (reader === undefined) return []
  const texts = textsShown(commands, at, reader.files(words.slice(1), commands), reader.own, textsOfLine)
  const options = reader.options(words.slice(1), [...new Set(texts)], commands)
  return options.filter((words) => words.length > 0).map((given) => ({ ...command, words: [...command.words, ...given], isGiven: true }))
}

/** The commands that a tool takes from its files of settings and lists of commands, and from the options that those files give, as far as the line shows them. */
function runByFiles<T extends SimpleCommand>(commands: readonly T[], at: number, textsOfLine: () => readonly string[], fromSettings: readonly T[]): readonly T[] {
  const command = commands[at] as T
  if (command.isGiven === true) return []
  const words = effective(command.words)
  const reader = hasRunFiles(words[0] ?? '') ? runFilesOf(words, command.inputs ?? [], commands.flatMap((one) => one.words)) : null
  const texts = reader === null ? [] : textsShown(commands, at, reader.files, reader.own, textsOfLine)
  const lines = [...new Set([...texts.flatMap((text) => reader?.lines(text) ?? []), ...fromSettings.flatMap((one) => linesOfOptions(words, one.words.slice(command.words.length)))])]
  if (lines.length === 0) return []
  checkTime()
  if (lines.reduce((sum, line) => sum + line.length, 0) > MOST_SHELL_TEXT) throw new OutOfTime()
  const alone = { ...command, filled: undefined, expanding: undefined, inputs: undefined, heredocs: undefined, isPiped: undefined, definesFunction: undefined }
  return [...movesInFront(command), ...lines.flatMap((line) => withInputGiven(allCommands(line)).map((one) => ({ ...one, isApart: one.isApart ?? line })))].map((one) => ({ ...alone, ...one, scope: [...(command.scope ?? []), `${at}f`, ...(one.scope ?? [])], isGiven: true }))
}

/** A command as its files of settings give it, and what its tool runs by them. */
function withRunFiles<T extends SimpleCommand>(commands: readonly T[], at: number, textsOfLine: () => readonly string[]): readonly T[] {
  const fromSettings = givenBySettings(commands, at, textsOfLine)
  return [...fromSettings, ...runByFiles(commands, at, textsOfLine, fromSettings)]
}

/** The commands of a line, with each that `xargs` or `parallel` runs once more with the words that the line shows on its input. */
export function withInputGiven<T extends SimpleCommand>(commands: readonly T[], isShown = false): readonly T[] {
  const isOfInterest = ({ words }: SimpleCommand): boolean => words.some((word) => SETTINGS.has(toolOf(word)) || hasRunFiles(word) || nameOf(word).endsWith('xargs') || PARALLELS.has(nameOf(word)) || SHELLS.has(toolOf(word)) || runsCode(word) || isTransferProgram(word) || nameOf(word) === 'expect') || startsShellOnInput(words, unwrap(words).rest, unwrap(words).wrappers)
  if (!commands.some(isOfInterest)) return commands
  let texts: readonly string[] | null = null
  const textsOfLine = (): readonly string[] => (texts ??= [...new Set(commands.flatMap(textsOf))])
  const withFolders = (one: SimpleCommand): readonly string[] => textsWithFolders(commands, one)
  let given: readonly string[] | null = null
  const givenInLine = (): readonly string[] => (given ??= [...new Set(commands.flatMap(withFolders))])
  return commands.flatMap((command, at) => [command, ...(command.isGiven !== true && unwrap(command.words).wrappers.has('xargs') ? givenTo(command, inputOf(commands, at, givenInLine, withFolders)) : []), ...madeByParallel(commands, at, givenInLine, isShown), ...runByShell(commands, at, textsOfLine), ...withRunFiles(commands, at, textsOfLine)])
}
