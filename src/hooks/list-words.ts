/** How the words of a command and the names of a list are written as words of a line of shell. */

import { toolOf } from './tool-names.ts'
import type { ListForm } from './list-takers.ts'
import { wordsOfInput } from './given-by-input.ts'

/** The variable that stands for a name that cannot be told: it gets the answer that any value which the line does not show gets. */
export const UNSEEN = '$LISTED'

/** The most names, and the most text, that are read out of one list. */
const MOST_NAMES = 500
const MOST_TEXT = 64 * 1024

const single = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`

/** A name as it stands in a list: nothing in it is filled in by a shell. */
export const literal = (name: string): string => single(name)

/** A word of the command as it is written: in double quotes where the shell puts something into it, so that it still does. */
export function written(word: string, isFilled: boolean): string {
  if (word.includes('$()')) return `"${UNSEEN}"`
  if (isFilled || word.includes(UNSEEN)) return `"${word.replace(/["\\`]/g, '\\$&')}"`
  if (/^~(?:\/[\w.+=@%,/-]*)?$/.test(word) || /^[\w.+=@%,/:-]+$/.test(word)) return word
  return single(word)
}

/** A line of a list of checksums: the digest and the name, in either of the two ways that the programs write it. */
const CHECKSUM = /^\\?[0-9A-Fa-f]{32,128}[ \t]+\*?(.+)$|^[A-Z0-9-]+ \((.+)\) = [0-9A-Fa-f]+$/

/** The names that a text holds, or null where they cannot be told from it: the shell fills something in, or it holds more than is read. */
export function namesIn(text: string, form: ListForm, isNul: boolean): readonly string[] | null {
  if (text.length > MOST_TEXT) return null
  if (form === 'words' && !isNul) return atMost(wordsOfInput(text))
  const lines = text.split(isNul ? /\0|\\0+|\\x00/ : /\n/).filter((line) => line !== '')
  if (form !== 'sums') return atMost(lines)
  const found = lines.filter((line) => !/^\s*(?:#|$)/.test(line)).map((line) => CHECKSUM.exec(line))
  if (found.some((match) => match === null)) return null
  return atMost(found.map((match) => ((match as RegExpExecArray)[1] ?? (match as RegExpExecArray)[2]) as string))
}

const atMost = (names: readonly string[]): readonly string[] | null => (names.length > MOST_NAMES ? null : names)

/** The programs of a pipe that only pick or order lines. */
const PICKS = new Set(['grep', 'egrep', 'fgrep', 'sort', 'head', 'tail', 'uniq'])

/** Whether a command of a pipe only picks or orders the lines it is given: no file of its own, and no option that writes another line than the one that came. */
export function onlyPicks(words: readonly string[]): boolean {
  const name = toolOf(words[0] ?? '')
  if (!PICKS.has(name)) return false
  const options = words.slice(1).filter((word) => word.startsWith('-') && word !== '-')
  const operands = words.slice(1).filter((word, at) => !word.startsWith('-') && !/^-(?:n|c|k|t|e|m)$/.test(words[at] ?? ''))
  if (/grep$/.test(name)) return !options.some((word) => /^-(?!-)[A-Za-z]*[oclLnbHZ]|^--(?:only-matching|count|files-with|line-number|byte-offset|with-filename|null)/.test(word)) && operands.length <= (options.some((word) => /^-[A-Za-z]*[ef]/.test(word)) ? 0 : 1)
  if (name === 'sort') return !options.some((word) => /^-[A-Za-z]*o|^--output/.test(word)) && operands.length === 0
  if (name === 'uniq') return !options.some((word) => /^-[A-Za-z]*c|^--count/.test(word)) && operands.length === 0
  return operands.every((word) => /^\d+$/.test(word))
}

/** The text that a `sed` puts in front of each line and does no more, or null: one script `s<sign>^<sign>text<sign>`, the text a plain path below the folder. */
export function prefixOf(words: readonly string[]): string | null {
  if (toolOf(words[0] ?? '') !== 'sed') return null
  const script = words.length === 2 ? words[1] : words.length === 3 && words[1] === '-e' ? words[2] : undefined
  const found = /^s(.)\^\1([\w./-]*)\1$/.exec(script ?? '')
  const text = found?.[2]
  return text === undefined || text.startsWith('/') || text.split('/').includes('..') ? null : text
}
