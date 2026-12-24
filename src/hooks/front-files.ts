import { isAssignment, unwrap } from './command-reach.ts'
import { toolOf } from './tool-names.ts'

/**
 * The files that a program in front of a command is given by its own options (`xargs -a file`, `time -o file`, `bwrap --bind dir dir`): they are judged like the ones the command names.
 */

/** The letters of a short option that are looked behind for a value written on to them. */
const MOST_LETTERS = 8

/** The words of the programs in front of a command, from the first of them on: none where nothing runs it. The assignments before that are the shell's; a word like one behind it is a program's (`dd if=…`). */
export function wordsInFront(words: readonly string[]): readonly string[] {
  const { rest, wrappers } = unwrap(words)
  const before = wrappers.size === 0 ? [] : words.slice(0, words.length - rest.length)
  return before.slice(Math.max(0, before.findIndex((word) => !isAssignment(word))))
}

/** Each path that such a word may hold: the word, what stands behind the letters of a short option (`-0afile`), and each side of a colon (`from:to`). */
export function pathsIn(word: string): readonly string[] {
  const letters = /^-[A-Za-z0-9]+/.exec(word)?.[0] ?? ''
  const attached = letters === '' ? [] : Array.from({ length: Math.min(letters.length, MOST_LETTERS) - 1 }, (_, at) => word.slice(at + 2))
  const whole = [word, ...attached].filter((one) => one !== '')
  const sides = whole.filter((one) => one.includes(':')).flatMap((one) => one.slice(one.indexOf('=') + 1).split(':'))
  return [...new Set([...whole, ...sides.filter((one) => one !== '')])]
}

/** The option of `time` that names the file it writes its figures to, alone and with the file written on to it. */
const TIME_OUTPUT = /^(?:-[ahlpqvV]*o|--o(?:u(?:t(?:p(?:ut?)?)?)?)?)$/
const TIME_OUTPUT_JOINED = /^(?:-[ahlpqvV]*o|--o(?:u(?:t(?:p(?:ut?)?)?)?)?=)(.+)$/s
/** The options of `bwrap` that bind a folder so that the command may write in it. */
const WRITABLE_BINDS = new Set(['--bind', '--bind-try', '--dev-bind', '--dev-bind-try'])
/** The option of `proot` that binds a folder, which the command may write in, alone and with the folder written on to it. */
const PROOT_BIND = /^(?:-[bm]|--bind|--mount)$/
const PROOT_BIND_JOINED = /^(?:-[bm]|--bind=|--mount=)(.+)$/s

/** The options by which the words behind a program in front are not a command but files or folders that it writes (`sudo -e file`, `busybox --install folder`). */
const WRITES_WHAT_FOLLOWS: ReadonlyMap<string, RegExp> = new Map([
  ['sudo', /^(?:-[ABbEHiKklNnPSsVv]*e[A-Za-z]*|--e(?:d(?:it?)?)?)$/],
  ['busybox', /^--install$/],
])

const valuesOf = (words: readonly string[], alone: (word: string) => boolean, joined: RegExp): readonly string[] =>
  words.flatMap((word, at) => {
    if (alone(word)) return words.slice(at + 1, at + 2)
    const value = joined.exec(word)?.[1]
    return value === undefined ? [] : [value]
  })

/** The files and folders that the programs in front of a command write, or let it write under another path. */
export function writtenInFront(words: readonly string[]): readonly string[] {
  const front = wordsInFront(words)
  const behind = (tool: string): readonly string[] => {
    const at = front.findIndex((word) => toolOf(word) === tool)
    return at === -1 ? [] : front.slice(at + 1)
  }
  const isFollowedByFiles = [...WRITES_WHAT_FOLLOWS].some(([tool, option]) => behind(tool).some((word) => option.test(word)))
  return [
    ...(isFollowedByFiles ? unwrap(words).rest.filter((word) => !word.startsWith('-')) : []),
    ...valuesOf(behind('time'), (word) => TIME_OUTPUT.test(word), TIME_OUTPUT_JOINED),
    ...valuesOf(behind('bwrap'), (word) => WRITABLE_BINDS.has(word), /(?!)/),
    ...valuesOf(behind('proot'), (word) => PROOT_BIND.test(word), PROOT_BIND_JOINED).map((bound) => bound.split(':')[0] as string),
  ]
}
