import { checkTime } from './judging-time.ts'
import { toolOf } from './tool-names.ts'
import { behindFolders, signsWritten, withoutOpenedShells } from './typed-lines.ts'

/**
 * The command lines in the code that an editor is given in its words, for itself or for one that already runs (`nvim --remote-send ':!line<CR>'`, `vim -c '!line'`,
 * `emacsclient --eval '(shell-command "line")'`, `kak -e 'nop %sh{line}'`). The code is not run or parsed: each text in it that may be a line is read as one, behind the folders it goes to.
 */

/** The editors with commands of a line, which run a program behind `!`. */
const LINE_EDITORS = new Set(['vim', 'mvim', 'nvim-qt', 'neovide', 'kak', 'subl', 'sublime_text'])

/** A key as `--remote-send` and `execute-keys` name it, as the sign it types; one that types none ends what was typed. */
const keysWritten = (text: string): string =>
  text.replace(/<(space|lt|gt|bar|bslash|tab)>/gi, (_, key: string) => ({ space: ' ', lt: '<', gt: '>', bar: '|', bslash: '\\', tab: ' ' })[key.toLowerCase()] as string).replace(/<(?:[CSMAD]-[^<>\s]{1,12}|cr|enter|return|ret|nl|esc)>/gi, '\n')

/** The texts in quotes of a code, without the quotes. */
const textsInQuotes = (code: string): readonly string[] =>
  [...code.matchAll(/"((?:[^"\\]|\\.)*)(?:"|$)|'((?:[^']|'')*)'/gs)].map((found) => (found[1] === undefined ? (found[2] as string).replaceAll("''", "'") : signsWritten(found[1].replace(/\\(["\\])/g, '$1'))))

/** What a line of the editor's own commands runs, as lines of shell: what stands behind `!` or `:terminal`. Another `!` may stand in front of the one that runs a program (`silent! !line`, `q! | !line`). */
function linesOfCommand(line: string): readonly string[] {
  const shell = /^[^!]*!(.*)$/s.exec(line)?.[1]
  const terminal = /(?:^|[\s:|])te(?:r(?:m(?:i(?:n(?:al?)?)?)?)?)?!?\s+(?:\+\+\S+\s+)*(.*)$/s.exec(line)?.[1]
  return [...(shell === undefined ? [] : [shell, ...shell.split('!')]), ...(terminal === undefined ? [] : [terminal])]
}

/** The folders that a line of the editor's own commands goes to, by its `cd`, `lcd` and `tcd`. */
const foldersOfCommand = (line: string): readonly string[] => [...line.matchAll(/(?:^|[|:]|\s)(?:[lt]?cd|[lt]?chd(?:ir?)?)!?\s+([^|\s][^|]*)/g)].map((found) => found[1] as string)
/** The folders that a code goes to by a call (`chdir("folder")`, `vim.cmd.cd("folder")`), or starts a program in (`cwd = "folder"`). */
const foldersOfCall = (code: string): readonly string[] => [...code.matchAll(/(?:\b(?:[lt]?cd|chdir|nvim_set_current_dir)\s*\(\s*|\bcwd['"]?\s*[=:]\s*)(?:"([^"]*)"|'([^']*)')/g)].map((found) => (found[1] ?? found[2]) as string)
/** What the address of a terminal runs (`term://folder//line`), in its folder. */
const linesOfAddress = (code: string): readonly string[] => {
  const address = /\bterm:\/\/(.*)$/s.exec(code)?.[1]
  const [, folder, line] = /^(.*?)\/\/(?:\d+:)?(.*)$/s.exec(address ?? '') ?? []
  return address === undefined ? [] : [address, ...(line === undefined ? [] : [`cd ${folder}\n${line}`])]
}

/** A word of an editor with the option in front of the code taken off (`+code`, `-ccode`, `--option=code`). */
const codeOf = (word: string): string => word.replace(/^(?:\+|--[\w-]+=|-c(?=.))/, '')

/** The lines in the code of an editor with commands of a line. A key that starts the typing (`i`, `A`) may stand in front of a line that is typed into a window with a shell. */
function linesOfLineEditor(words: readonly string[]): readonly string[] {
  const codes = words.map((word) => keysWritten(codeOf(word)))
  const typed = words.flatMap((word, at) => (/^--remote-send(?:=|$)/.test(word) ? (word.includes('=') ? codes[at] : codes[at + 1]) ?? [] : []))
  const blocks = codes.flatMap((code) => code.split(/%sh[{(<[|]/).slice(1).map((block) => block.replace(/[})>\]|][^})>\]|]*$/, '')))
  const commands = [...codes, ...codes.flatMap(textsInQuotes)].flatMap((code) => code.split('\n'))
  return behindFolders([...commands.flatMap(foldersOfCommand), ...codes.flatMap(foldersOfCall)], [...commands.flatMap(linesOfCommand), ...codes.flatMap(linesOfAddress), ...typed, ...typed.map((text) => text.replace(/^\s*[aAiIoO]/, '')), ...blocks, ...codes.flatMap(linesOfTexts)])
}

/** The lines that a code hands on in texts in quotes: each of them, and all of them as the words of one command (`call-process "cp" … "a" "b"`). */
function linesOfTexts(code: string): readonly string[] {
  const texts = textsInQuotes(code)
  return texts.length === 0 ? [] : [...texts.filter((text) => /[\s;|&<>()`]/.test(text)), texts.join(' ')]
}

/** The lines in the code of emacs: its texts, behind the folders that the code goes to. */
function linesOfLisp(words: readonly string[]): readonly string[] {
  const codes = words.filter((word) => word.includes('('))
  const folders = codes.flatMap((code) => [...code.matchAll(/(?:\(\s*cd|default-directory)\s+"((?:[^"\\]|\\.)*)"/g)].map((found) => found[1] as string))
  return behindFolders(folders, codes.flatMap(linesOfTexts))
}

/** What AppleScript, or JavaScript in its place, hands to a shell or types into a window: the texts behind these words, up to the end of the line. */
const HANDS_A_LINE = /\b(?:do\s*(?:shell\s*)?script|write\s*text|keystroke)\b([^\n]*)/gi
/** The lines in a code of `osascript`: each text, those of one call together (`"cp x " & "y"`), and all of them one after the other, since they may be typed into one window. */
function linesOfAppleScript(codes: readonly string[]): readonly string[] {
  const calls = codes.flatMap((code) => [...code.matchAll(HANDS_A_LINE)].map((found) => textsInQuotes(found[1] as string)))
  return [...calls.flat(), ...calls.map((texts) => texts.join('')), calls.flat().join('\n')].filter((line) => line !== '')
}

/** The command lines in the words that an editor or `osascript` is given, and in the texts on its input (`kak -p session <<< 'code'`, `ex -s file <<E`); none for any other program. */
export function linesOfEditor(words: readonly string[], inputs: readonly string[] = []): readonly string[] {
  checkTime()
  const program = toolOf(words[0] ?? '')
  const given = [...words.slice(1), ...inputs]
  const lines = program === 'emacs' ? linesOfLisp(given) : program === 'osascript' ? linesOfAppleScript(given) : LINE_EDITORS.has(program) ? linesOfLineEditor(given) : []
  return [...new Set(lines.map(withoutOpenedShells))]
}
