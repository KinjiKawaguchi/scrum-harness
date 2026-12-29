import { nameOf } from './disk-names.ts'
import { checkTime, OutOfTime } from './judging-time.ts'
import { linesHandedOver, openTextOf, textsOfScript, withoutComments } from './script-lines.ts'
import { toolOf } from './tool-names.ts'
import { behindFolders, signsWritten, withoutOpenedShells } from './typed-lines.ts'

/**
 * The command lines in the code that an editor is given in its words, for itself or for one that already runs (`nvim --remote-send ':!line<CR>'`, `vim -c '!line'`,
 * `emacsclient --eval '(shell-command "line")'`, `kak -e 'nop %sh{line}'`). The code is not run or parsed: each text in it that may be a line is read as one, behind the folders it goes to.
 */

/** The editors with commands of a line, which run a program behind `!`. */
export const LINE_EDITORS = new Set(['vim', 'mvim', 'nvim-qt', 'neovide', 'kak', 'subl', 'sublime_text'])

/** A key as `--remote-send` and `execute-keys` name it, as the sign it types; one that types none ends what was typed. */
const keysWritten = (text: string): string =>
  text.replace(/<(space|lt|gt|bar|bslash|tab)>/gi, (_, key: string) => ({ space: ' ', lt: '<', gt: '>', bar: '|', bslash: '\\', tab: ' ' })[key.toLowerCase()] as string).replace(/<(?:[CSMAD]-[^<>\s]{1,12}|cr|enter|return|ret|nl|esc)>/gi, '\n')

/** The texts in quotes of a code, without the quotes. */
const textsInQuotes = (code: string): readonly string[] =>
  [...code.matchAll(/"((?:[^"\\]|\\.)*)(?:"|$)|'((?:[^']|'')*)'/gs)].map((found) => (found[1] === undefined ? (found[2] as string).replaceAll("''", "'") : signsWritten(found[1].replace(/\\(["\\])/g, '$1'))))

/** A command of `ex` or `ed` that runs a program: `!` behind the lines it is for, or behind the command that reads its output or writes to it (`1,5w !line`, `r !line`, `g/a/!line`). */
const RUNS_A_PROGRAM = /^[\s:]*(?:sil(?:ent)?!?\s+)?(?:[\d.,;$%+-]|'\w|\/[^/]*\/|\?[^?]*\?)*\s*(?:(?:r(?:ead?)?|w(?:r(?:i(?:te?)?)?)?|e(?:d(?:it?)?)?)!?\s+|[gv]\/.*\/\s*)?!(.*)$/i
/** The lines that such commands run, without what only looks like one in a text that is put into the file (`#!/bin/sh`). */
const linesOfPrograms = (codes: readonly string[]): readonly string[] => codes.flatMap((code) => code.split('\n')).flatMap((line) => RUNS_A_PROGRAM.exec(line)?.[1] ?? [])

/** The editors that start a program with their own input: what they have not read of it goes to the program. */
const LEAVES_ITS_INPUT = new Set(['vim', 'ed'])
/** The lines that an editor runs while its own input is open to them, and so may read what the line gives the editor. */
export const editorLinesOnInput = (words: readonly string[], inputs: readonly string[]): readonly string[] =>
  LEAVES_ITS_INPUT.has(toolOf(words[0] ?? '')) && nameOf(words[0] ?? '') !== 'nvim' ? linesOfPrograms([...words.slice(1).map(codeOf), ...inputs]) : []

/** What a line of the editor's own commands runs, as lines of shell: what stands behind `!` or `:terminal`. Another `!` may stand in front of the one that runs a program (`silent! !line`, `q! | !line`). */
function linesOfCommand(line: string): readonly string[] {
  const shell = /^[^!]*!(.*)$/s.exec(line)?.[1]
  const terminal = /(?:^|[\s:|])te(?:r(?:m(?:i(?:n(?:al?)?)?)?)?)?!?\s+(?:\+\+\S+\s+)*(.*)$/s.exec(line)?.[1]
  return [...(shell === undefined ? [] : [shell, ...shell.split('!')]), ...(terminal === undefined ? [] : [terminal])]
}

/** The folders that a line of the editor's own commands goes to, by its `cd`, `lcd` and `tcd`. */
const foldersOfCommand = (line: string): readonly string[] => [...line.matchAll(/(?:^|[|:]|\s)(?:[lt]?cd|[lt]?chd(?:ir?)?)!?\s+([^|\s][^|]*)/g)].map((found) => found[1] as string)
/** The folders that a code goes to by a call (`chdir("folder")`, `vim.cmd.cd("folder")`), or starts a program in (`cwd = "folder"`). */
const foldersOfCall = (code: string): readonly string[] => [...code.matchAll(/(?:\b(?:[lt]?cd|chdir|nvim_set_current_dir)\s*[({]\s*|\bvim\.cmd\.[lt]?cd\s*|\bcwd['"]?\s*[=:]\s*)(?:"([^"]*)"|'([^']*)')/g)].map((found) => (found[1] ?? found[2]) as string)
/** What the address of a terminal runs (`term://folder//line`), in its folder. */
const linesOfAddress = (code: string): readonly string[] => {
  const address = /\bterm:\/\/(.*)$/s.exec(code)?.[1]
  const [, folder, line] = /^(.*?)\/\/(?:\d+:)?(.*)$/s.exec(address ?? '') ?? []
  return address === undefined ? [] : [address, ...(line === undefined ? [] : [`cd ${folder}\n${line}`])]
}

/** A word of an editor with the option in front of the code taken off (`+code`, `-ccode`, `--option=code`). */
const codeOf = (word: string): string => word.replace(/^(?:\+|--[\w-]+=|-c(?=.))/, '')

/** The calls by which the code of such an editor hands a line to a shell. */
const CALLS_A_SHELL = String.raw`\b(?:system(?:list)?|jobstart|job_start|termopen|term_start|execute|popen)\s*\(`

/** The calls by which it runs a command of the editor. */
const CALLS_A_COMMAND = String.raw`\bexe(?:c(?:u(?:te?)?)?)?\b|\bvim\.cmd\b`

/** The lines in the code of an editor with commands of a line. A key that starts the typing (`i`, `A`) may stand in front of a line that is typed into a window with a shell. */
function linesOfLineEditor(words: readonly string[]): readonly string[] {
  const codes = words.map((word) => keysWritten(codeOf(word)))
  const typed = words.flatMap((word, at) => (/^--remote-send(?:=|$)/.test(word) ? (word.includes('=') ? codes[at] : codes[at + 1]) ?? [] : []))
  const blocks = codes.flatMap((code) => code.split(/%sh[{(<[|]/).slice(1).map((block) => block.replace(/[})>\]|][^})>\]|]*$/, '')))
  const commands = [...codes, ...codes.flatMap(textsInQuotes), ...linesHandedOver(codes.join('\n'), CALLS_A_COMMAND)].flatMap((code) => code.split('\n'))
  return behindFolders([...commands.flatMap(foldersOfCommand), ...codes.flatMap(foldersOfCall)], [...commands.flatMap(linesOfCommand), ...codes.flatMap(linesOfAddress), ...typed, ...typed.map((text) => text.replace(/^\s*[aAiIoO]/, '')), ...blocks, ...codes.flatMap(linesOfTexts), ...linesHandedOver(codes.join('\n'), CALLS_A_SHELL)])
}

/** The lines that a code hands on in texts in quotes: each of them, and all of them as the words of one command (`call-process "cp" … "a" "b"`). */
function linesOfTexts(code: string): readonly string[] {
  const texts = [...textsInQuotes(code), ...[...code.matchAll(/\[\[(.*?)\]\]/gs)].map((found) => found[1] as string)]
  return texts.length === 0 ? [] : [...texts.filter((text) => /[\s;|&<>()`]/.test(text)), texts.join(' ')]
}

/** The lines in the code of emacs: its texts, behind the folders that the code goes to. */
function linesOfLisp(words: readonly string[]): readonly string[] {
  const codes = words.filter((word) => word.includes('('))
  const folders = codes.flatMap((code) => [...code.matchAll(/(?:\(\s*cd|default-directory)\s+"((?:[^"\\]|\\.)*)"/g)].map((found) => found[1] as string))
  return behindFolders(folders, codes.flatMap(linesOfTexts))
}

/** What AppleScript, or JavaScript in its place, hands to a shell or types into a window stands behind these words. */
const HANDS_A_LINE = String.raw`\b(?:do\s*(?:shell\s*)?script|write\s*text|keystroke)\b|\bsystem\s*\(`
/** The most that is read of a script and of the scripts in its texts: more takes longer than a hook has. */
const MOST_OF_SCRIPTS = 200_000

/** Whether a script hands a line over. In a text of it a sign may stand in front of the call by its name (`\\ndo script`). */
const handsOver = (code: string): boolean => [code, signsWritten(code)].some((one) => new RegExp(HANDS_A_LINE, 'i').test(one))

/** The lines in the code of `osascript`, whose words are the lines of one script. A text may be a script itself (`run script "do shell script …"`), an open one too, and each is read once. */
function linesOfAppleScript(words: readonly string[]): readonly string[] {
  // A carriage return ends a line of a script too, and with it a comment.
  const scripts = new Set([words.filter((word) => word !== '-e').join('\n').replace(/\r\n?/g, '\n')])
  const found: string[] = []
  let read = 0
  // The set grows while it is gone through, by the texts of the script at hand.
  for (const code of scripts) {
    if (!handsOver(code)) continue
    read += code.length
    if (read > MOST_OF_SCRIPTS) throw new OutOfTime()
    const { lines, texts } = linesOfOneScript(code)
    found.push(...lines)
    for (const text of texts) scripts.add(text)
  }
  return [...new Set(found)]
}

/**
 * The lines of one script, and its texts: what each call hands over, all of that one after the other, since it may be typed into one window, and each text of a script with such a call, since any of
 * them may be handed over by way of a function or the clipboard.
 */
function linesOfOneScript(code: string): { readonly lines: readonly string[]; readonly texts: readonly string[] } {
  const call = new RegExp(HANDS_A_LINE, 'i')
  // Which of the two languages it is, the line need not say. Each line is read by itself as well, and from its first call on, since a quote may stand where neither reading looks for it (`/"/`).
  const lines = code.split('\n')
  const behind = lines.map((line) => line.slice(Math.max(0, line.search(call))))
  const readings = [[code], lines, behind].flatMap((codes) => [0, 1].map((language) => codes.map((one) => withoutComments(one)[language] as string)))
  const calls = readings.map((codes) => codes.flatMap((one) => linesHandedOver(one, HANDS_A_LINE)))
  const texts = [...new Set(readings.flat().flatMap(textsOfScript))]
  // The texts in quotes behind a call as they are written: a comment sign or a quote may stand in a pattern (`/\/*#/`), where every reading above takes it for one.
  const asWritten = behind.filter((line) => call.test(line)).map(textsInQuotes)
  // In the wrong language a comment can still make a text of what is script, and as a command line `do script` runs the program `script`: an open text is none, and the words of a call are taken off an end.
  const open = new Set(readings.flat().map(openTextOf))
  const closed = texts.filter((text) => !open.has(text)).map((text) => text.replace(new RegExp(`(?:${HANDS_A_LINE})\\s*$`, 'i'), ''))
  return { lines: [...calls.flat(), ...calls.map((found) => found.join('\n')), ...asWritten.flat(), ...asWritten.map((found) => found.join('')), asWritten.flat().join('\n'), ...closed, closed.join('\n')], texts }
}

/** Whether a program runs the code of an editor or a script, which it may be given on its input. */
export const runsCode = (word: string): boolean => ['emacs', 'osascript', 'ed'].includes(toolOf(word)) || LINE_EDITORS.has(toolOf(word))

/** The command lines in the words that an editor or `osascript` is given, and in the texts on its input (`kak -p session <<< 'code'`, `ex -s file <<E`); none for any other program. */
export function linesOfEditor(words: readonly string[], inputs: readonly string[] = []): readonly string[] {
  checkTime()
  const program = toolOf(words[0] ?? '')
  const given = [...words.slice(1), ...inputs]
  const lines = program === 'emacs' ? linesOfLisp(given) : program === 'osascript' ? linesOfAppleScript(given) : program === 'ed' ? linesOfPrograms(given) : LINE_EDITORS.has(program) ? linesOfLineEditor(given) : []
  return [...new Set(lines.map(withoutOpenedShells))]
}
