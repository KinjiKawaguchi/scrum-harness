import { nameOf, onDisk } from './disk-names.ts'
import { checkTime } from './judging-time.ts'
import { signsWritten, withoutOpenedShells } from './typed-lines.ts'

/**
 * The programs that open a window in which a shell or a command runs: a terminal, or a multiplexer that is told to open one. The window starts in a folder that an option gives, and
 * a terminal takes the command either as words of its own, which are read like those behind any program, or as one word, which it runs as a command line.
 */

/** The terminals, whose words with a blank in them may be command lines. */
const TERMINALS = new Set([
  'alacritty', 'foot', 'footclient', 'ghostty', 'gnome-terminal', 'kgx', 'kitty', 'konsole', 'lxterminal', 'mate-terminal', 'ptyxis', 'qterminal', 'rxvt', 'st', 'terminator', 'terminology', 'tilix',
  'urxvt', 'urxvtc', 'uxterm', 'wezterm', 'wezterm-gui', 'wt', 'x-terminal-emulator', 'xfce4-terminal', 'xterm',
])

/** The options that give the folder of a window, for the programs whose own form is not one that every program is asked for (`--cwd`, `--working-directory`, `-D`), with the folder in the same word or in the next one. */
const WINDOW_FOLDERS: readonly (readonly [RegExp, RegExp])[] = [
  // Other letters may stand in front (`split-window -hfc folder`). Which of them take a value differs from one command to the next, so none is left out.
  [/^(?:tmux|tmate|byobu|psmux)$/, /^-[A-Za-z]*?c(.+)?$/s],
  [/^screen$/, /^chdir$/],
  [/^(?:kitty|st|wt)$/, /^(?:-d|--startingdirectory)(?:=(.+))?$/is],
  [/^u?rxvtc?$/, /^-cd$/],
  [/^tilix$/, /^-w$/],
  [/^xfce4-terminal$/, /^--default-working-directory(?:=(.+))?$/s],
]
/** The commands of a multiplexer that open a window over the others, where `-d` is the option for its folder. Everywhere else it takes no value. */
const OPENS_A_POPUP = /^(?:popup|display-p(?:o(?:p(?:up?)?)?)?)$/

/** The folders that windows start in, as the options of the program that opens them give them. A folder too many only adds a place that a command is judged in. */
export function foldersOfWindows(words: readonly string[]): readonly string[] {
  const at = words.findIndex((word) => WINDOW_FOLDERS.some(([program]) => program.test(nameOf(word))))
  if (at === -1) return []
  const form = (WINDOW_FOLDERS.find(([program]) => program.test(nameOf(words[at] as string))) as readonly [RegExp, RegExp])[1]
  const popupAt = words.findIndex((word) => OPENS_A_POPUP.test(word))
  return words.flatMap((word, index) => {
    if (index <= at) return []
    // Behind a popup another command may follow, so a word is read in both ways: `-dc` is the folder `c` there, and two options elsewhere.
    const found = [form.exec(word), popupAt !== -1 && index > popupAt ? /^-[A-Za-z]*?d(.+)?$/s.exec(word) : null]
    return found.flatMap((one) => (one === null ? [] : (one[1] ?? words[index + 1] ?? [])))
  })
}

/** Whether a word is the name of a terminal. */
const isTerminal = (word: string): boolean => TERMINALS.has(onDisk(nameOf(word)))
/** The programs that open windows and are no terminal by name. */
const OPENS_WINDOWS = new Set(['tmux', 'tmate', 'byobu', 'psmux', 'zellij', 'kitten'])
/** Whether a program that opens windows is among the words: a command that stands there as words of its own starts in the folder of the window. */
export const opensAWindow = (words: readonly string[]): boolean => words.some((word) => isTerminal(word) || OPENS_WINDOWS.has(nameOf(word)))

/** The word behind which a terminal takes the words of the command that it runs. */
const COMMAND_BEHIND = /^(?:--|-e|-x|--execute)$/

/** What an application is started with: `open -na Name --args words` runs `name words`. Null for any other command. */
function applicationOpened(words: readonly string[]): readonly string[] | null {
  const from = nameOf(words[0] ?? '') === 'open' ? words.indexOf('--args') : -1
  if (from === -1) return null
  // `-a` takes a name or the path of the application, `-b` its identifier, whose last part is the name.
  const at = words.findIndex((word, index) => index > 0 && index < from && /^-[A-Za-z]*[ab]$/.test(word))
  const name = nameOf(words[at + 1] ?? '').toLowerCase().replace(/\.app$/, '')
  return at === -1 ? null : [(words[at] as string).endsWith('b') ? name.replace(/^.*\./s, '') : name, ...words.slice(from + 1)]
}

/** The command that stands in the words of a command that opens a window: the application that `open` starts, and what a terminal runs in its window. */
export function commandOpened(words: readonly string[]): readonly string[] | null {
  if (!isTerminal(words[0] ?? '')) return applicationOpened(words)
  const at = words.findIndex((word) => COMMAND_BEHIND.test(word))
  return at === -1 || at + 1 >= words.length ? null : words.slice(at + 1)
}

/** The command lines among the words of a terminal: each word that holds more than a name, or the value of an option in the same word (`--command='line'`, with `raw:` in front where the text is typed). */
export function linesOfTerminal(words: readonly string[]): readonly string[] {
  if (!isTerminal(words[0] ?? '')) return []
  return words.slice(1).flatMap((word) => {
    checkTime()
    const line = word.replace(/^--?[\w-]+=/, '').replace(/^(?:raw|direct|shell):/, '')
    return /[\s;|&<>()`]/.test(line) ? [withoutOpenedShells(signsWritten(line))] : []
  })
}
