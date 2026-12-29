import { nameOf } from './disk-names.ts'
import { checkTime } from './judging-time.ts'
import type { SimpleCommand } from './shell-words.ts'

/**
 * The programs that type a text into a shell that already runs, in another window or session: a terminal multiplexer, a terminal that takes commands, a program that presses the keys.
 * That shell runs the text as a command line, so it is handed on to be read as one. Such a program also runs lines of its own (`new-window`, `run-shell`), and one of its commands can
 * hold another, so each of its words is read as a line too.
 */

/** Programs of one kind: a multiplexer with commands and names for keys, and those that take a text behind a word of their own. */
export const MULTIPLEXERS = new Set(['tmux', 'tmate', 'byobu', 'psmux'])
/** The word behind which each of the others takes the text that it types. */
export const TYPES_BEHIND: ReadonlyMap<string, RegExp> = new Map([
  ['screen', /^(?:stuff|register)$/],
  ['zellij', /^write(?:-chars)?$/],
  ['wezterm', /^send-text$/],
  ['kitty', /^send-text$/],
  ['kitten', /^send-text$/],
  ['xdotool', /^type$/],
  ['ydotool', /^type$/],
  ['wtype', /^wtype$/],
  ['cliclick', /^t:/],
  ['ttyecho', /^ttyecho$/],
])
/** Those that put a blank between the words that they type; the others type them one behind the other. */
const TYPES_BLANKS = new Set(['kitty', 'kitten', 'ttyecho'])
/** Those that type what stands on their input or in a file: the line does not show that text. */
export const TYPES_ITS_INPUT = new Set(['dtach', 'dotool'])

/** Whether a word is the name of such a program. */
export const typesInto = (word: string): boolean => { const name = nameOf(word); return MULTIPLEXERS.has(name) || TYPES_BEHIND.has(name) || TYPES_ITS_INPUT.has(name) }

/** The commands of `tmux` that type a text, by their short names and as far as a name may be cut. */
const SENDS_KEYS = /^send(?:-k(?:e(?:ys?)?)?)?$/
const SETS_A_BUFFER = /^(?:setb|set-b(?:u(?:f(?:f(?:er?)?)?)?)?)$/
/** Its commands that take a text or commands from a file or its input. */
const TAKES_A_FILE = /^(?:loadb|loa(?:d(?:-[a-z]*)?)?|so(?:u(?:r(?:c(?:e(?:-f[a-z]*)?)?)?)?)?|-C{1,2})$/
/** The keys that end a line or begin a new one, and the ones that stand for a sign. */
const ENDS_A_LINE = /^(?:enter|kpenter|(?:c-|\^)[mjcdlu]|escape)$/i

/** What the keys of `send-keys` type: a name of a key as the sign it stands for, any other word as it is. Whether a key among them changes the text in a way that is not followed here, and the place of the first key. */
function keysTyped(words: readonly string[]): { readonly text: string; readonly isEdited: boolean; readonly at: number } {
  let at = 0
  let letters = ''
  for (; at < words.length && /^-./.test(words[at] as string); at += 1) {
    const word = words[at] as string
    if (word === '--') { at += 1; break }
    letters += word.slice(1)
    if (/[tNc]$/.test(word)) at += 1
  }
  const keys = words.slice(at)
  if (letters.includes('H')) return { text: keys.map((key) => String.fromCharCode(Number.parseInt(key, 16) || 0)).join('').replaceAll('\r', '\n'), isEdited: false, at }
  if (letters.includes('l')) return { text: keys.join('').replaceAll('\r', '\n'), isEdited: false, at }
  let isEdited = false
  const text = keys.map((key) => {
    if (ENDS_A_LINE.test(key)) return '\n'
    if (/^space$/i.test(key)) return ' '
    // The shell completes the name that stands in front of it.
    if (/^(?:tab|c-i|\^i)$/i.test(key)) return '*'
    if (/^0x[0-9a-f]+$/i.test(key)) return String.fromCharCode(Number.parseInt(key, 16) & 0xffff).replace('\r', '\n')
    if (!/^(?:(?:[CMS]-)+.+|\^.|up|down|left|right|home|end|[np]page|page(?:up|down)|pg(?:up|dn)|bspace|btab|dc|delete|ic|insert|f\d+|kp\S+)$/i.test(key)) return key
    isEdited = true
    return ''
  }).join('')
  return { text: text.replaceAll('\r', '\n'), isEdited, at }
}

/** The commands that one call of `tmux` holds: cut at a `;` that ends a word. */
function commandsOfTmux(words: readonly string[]): readonly (readonly string[])[] {
  const found: string[][] = [[]]
  for (const word of words) {
    const isEnd = /(?:^|[^\\]);$/s.test(word)
    const rest = isEnd ? word.slice(0, -1) : word.replace(/\\;$/, ';')
    if (rest !== '' || !isEnd) (found.at(-1) as string[]).push(rest)
    if (isEnd) found.push([])
  }
  return found
}

/** A text with the signs written out that such a program puts in their place (`\015`, `^M`, `\r`, `\x0d`). */
export const signsWritten = (text: string): string =>
  text.replace(/\\x([0-9a-f]{2})|\\([0-3]?[0-7]{2})|\\([rn])|\^([A-Za-z])/gi, (_, hex?: string, octal?: string, letter?: string, control?: string) => {
    const code = hex !== undefined ? Number.parseInt(hex, 16) : octal !== undefined ? Number.parseInt(octal, 8) : letter !== undefined ? 10 : (control as string).toUpperCase().charCodeAt(0) - 64
    return String.fromCharCode(code)
  }).replaceAll('\r', '\n')

type Typed = { /** What it types, or null where it types nothing that the line shows. */ readonly text: string | null; /** Whether it may type more than that, or something else. */ readonly isUntold: boolean; /** The place of the first word that is typed. */ readonly from: number }

const typedOf = (words: readonly string[]): Typed => {
  checkTime()
  const name = nameOf(words[0] ?? '')
  const nothing: Typed = { text: null, isUntold: TYPES_ITS_INPUT.has(name), from: words.length }
  if (MULTIPLEXERS.has(name)) {
    const parts = commandsOfTmux(words.slice(1)).flatMap((command) => {
      const at = command.findIndex((word) => SENDS_KEYS.test(word) || SETS_A_BUFFER.test(word))
      return at === -1 ? [] : [SENDS_KEYS.test(command[at] as string) ? keysTyped(command.slice(at + 1)) : { text: command.at(-1) ?? '', isEdited: false, at: 0 }]
    })
    const isUntold = words.slice(1).some((word) => TAKES_A_FILE.test(word)) || parts.some(({ isEdited }) => isEdited)
    const from = words.findIndex((word) => SENDS_KEYS.test(word) || SETS_A_BUFFER.test(word))
    return { text: parts.length === 0 ? null : parts.map(({ text }) => text).join(''), isUntold, from: from + 1 + (parts[0]?.at ?? words.length) }
  }
  const behind = TYPES_BEHIND.get(name)
  if (behind === undefined) return nothing
  const at = words.findIndex((word) => behind.test(word))
  const isFromFile = words.some((word) => /^(?:readbuf|source|--from-file.*|--file.*)$/.test(word))
  if (at === -1) return { ...nothing, isUntold: isFromFile }
  const said = name === 'cliclick' ? words.slice(at).filter((word) => word.startsWith('t:')).map((word) => word.slice(2)) : words.slice(at + 1).filter((word) => !/^-/.test(word))
  // The first word is the terminal that `ttyecho` types into, or the name of the register.
  const rest = name === 'ttyecho' || words[at] === 'register' ? said.slice(1) : said
  const text = words[at] === 'write' ? rest.map((code) => String.fromCharCode(Number(code) || 0)).join('') : rest.join(TYPES_BLANKS.has(name) ? ' ' : '')
  return { text: signsWritten(text), isUntold: isFromFile || rest.length === 0, from: at + (name === 'cliclick' ? 0 : 1) }
}

/**
 * A typed text without the shells that it only opens (`cd a && bash`, `docker exec -it a sh`). Such a shell reads the terminal, and what is typed there next is judged by itself.
 * One that the line gives something to run stays: behind a pipe, with an input of its own, in a group or a loop behind a pipe, or run by a program that gives it words.
 */
const GIVES_TO_A_SHELL = /\|&?\s*(?:[{(\n]|while\b|until\b|for\b|if\b)|\bexec\s+\d*<|\b(?:coproc|xargs|parallel|find)\b/
export const withoutOpenedShells = (text: string): string =>
  GIVES_TO_A_SHELL.test(text) ? text : text.split(/([\n;]+|(?<!\|)&+)/).map((part, at) => (at % 2 === 1 || /(?<!\|)\|(?!\|)|[<>]/.test(part) ? part : part.trimEnd().replace(/(^|\s|\/bin\/)(?:ba|z|da|k|fi)?sh(?:\s+(?:-[il]+|--login))*$/, '$1true'))).join('')

/** The most lines that are written once more for each folder. Above it all of them stand behind the folders together. */
const MOST_BEHIND_FOLDERS = 2_000
/** Lines as they are, and behind the folders that the code around them goes to: each by itself, so that a quote left open in one does not take in the next. */
export function behindFolders(folders: readonly string[], lines: readonly string[]): readonly string[] {
  const moves = [...new Set(folders)].map((folder) => `cd ${folder}`)
  if (moves.length === 0) return lines
  return [...lines, ...(moves.length * lines.length > MOST_BEHIND_FOLDERS ? [[...moves, ...lines].join('\n')] : lines.map((line) => [...moves, line].join('\n')))]
}

/** `expect` runs code that starts a program and types into it. */
export const isExpect = (words: readonly string[]): boolean => nameOf(words[0] ?? '') === 'expect'
/** The lines in the code of `expect`, which may stand in several words: each text in quotes or braces, what it sends put together, and what it starts, each behind the folders that the code goes to. */
function linesOfExpect(words: readonly string[]): readonly string[] {
  const code = words.slice(1).filter((word) => /\s/.test(word)).join('\n')
  const linesIn = (): readonly string[] => {
    checkTime()
    const texts = [...code.matchAll(/"((?:[^"\\]|\\.)*)"|\{([^{}]*)\}/gs)].map((found) => signsWritten(found[1] ?? found[2] ?? ''))
    const sent = [...code.matchAll(/\b(?:exp_)?send\s+(?:-\S+\s+)*(?:"((?:[^"\\]|\\.)*)"|\{([^{}]*)\}|([^\s;"{]+))/gs)].map((found) => signsWritten(found[1] ?? found[2] ?? found[3] ?? ''))
    return [...texts, sent.join(''), ...[...code.matchAll(/\b(?:(?:exp_)?spawn|exec|system)\s+([^;\n]+)/g)].map((found) => found[1] as string)]
  }
  const folders = [...code.matchAll(/(?:^|[;\n{])\s*cd\s+("[^"]*"|\{[^{}]*\}|[^\s;}]+)/g)].map((found) => (found[1] as string).replace(/^[{](.*)[}]$/s, '"$1"'))
  return behindFolders(folders, linesIn().map(withoutOpenedShells))
}

/** The lines that `expect` runs with its own input, by `system` and `exec`: what it has not read of its code goes to the program. A program that it spawns has a terminal of its own. */
export function expectLinesOnInput(words: readonly string[], inputs: readonly string[]): readonly string[] {
  if (!isExpect(words)) return []
  const code = [...words.slice(1).filter((word) => /\s/.test(word)), ...inputs].join('\n')
  return [...code.matchAll(/\b(?:exec|system)\s+(?:"((?:[^"\\]|\\.)*)"|\{([^{}]*)\}|([^;\n\]]+))/gs)].map((found) => found[1] ?? found[2] ?? (found[3] as string))
}

/** The lines that a command of such a program hands to a shell: what it types, and each of its words, with one of its own commands among them. */
export function linesTypedBy(words: readonly string[], inputs: readonly string[] = []): readonly string[] {
  if (isExpect(words)) return linesOfExpect([...words, ...inputs])
  if (!typesInto(words[0] ?? '')) return []
  const { text } = typedOf(words)
  const name = nameOf(words[0] ?? '')
  const isTmux = MULTIPLEXERS.has(name)
  // A word that is one name, or one variable, is no line.
  const own = words.slice(1).filter((word) => /[\s;|&<>()`]/.test(word)).flatMap((word) => {
    // `#(line)` in a text of `tmux` is a line that it runs.
    const inside = isTmux ? [...word.matchAll(/#\((.*)\)/gs)].map((found) => found[1] as string) : []
    const line = isTmux ? word : signsWritten(word)
    return [line, ...inside, ...(!/\s/.test(word) ? [] : isTmux ? [`tmux ${line}`] : name === 'screen' ? [`screen -X ${line}`] : [])]
  })
  return [...new Set([...(text === null ? [] : [text]), ...own].map(withoutOpenedShells))]
}

/** What the commands of a line type one after the other, where more than one types: a line may be typed in parts. */
export function typedInTurn(commands: readonly (readonly string[])[]): string | null {
  const texts = commands.filter((words) => typesInto(words[0] ?? '')).flatMap((words) => typedOf(words).text ?? [])
  return texts.length < 2 ? null : withoutOpenedShells(texts.join(''))
}

export const TYPED_REASON = "it types a text into a shell that runs, and the line does not show the text, in a line that names a file of the guard (the harness's own files or a key): write out what is typed, or put it in a script file"

/** Whether a command of a line may type a text that the line does not show: one from a variable, a substitution, a file or its input. */
export const hasUntoldTyping = (commands: readonly SimpleCommand[], effective: (words: readonly string[]) => readonly string[]): boolean =>
  commands.some((command, at) => {
    const words = effective(command.words)
    if (isExpect(words)) return commands[at - 1]?.isPiped === true || (command.heredocs ?? []).length > 0 || (command.inputs ?? []).length > 0
    if (!typesInto(words[0] ?? '')) return false
    const { isUntold, from } = typedOf(words)
    const front = command.words.length - words.length
    return isUntold || command.words.slice(0, front).some((word) => nameOf(word) === 'xargs') || (command.filled ?? []).some((place) => place >= front + from)
  })
