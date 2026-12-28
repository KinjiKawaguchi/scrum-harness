import { BEFORE_A_COMMAND } from './loop-heads.ts'
/**
 * The words of a command from the first group in parentheses on (`a(b)c d`, `(a|b)`, `*(N)`). The reader ends the command at such a group and gives what follows it as a command of its own; here the
 * words are kept as they were written, so that the command can be judged as the one it is.
 */

/** A word as the texts between its groups and the text in each group: one more text than groups. */
export interface GroupedWord {
  readonly texts: readonly string[]
  readonly groups: readonly string[]
}

const withLast = (words: readonly GroupedWord[], change: (last: GroupedWord) => GroupedWord): readonly GroupedWord[] => [...words.slice(0, -1), ...words.slice(-1).map(change)]

export class WordsWithGroups {
  words: readonly GroupedWord[] = []
  /** Whether the text directly behind the last group belongs to its word, or none is read yet, or the group ended its word (`apart`). */
  private behind: 'word' | 'apart' = 'apart'

  /** Adds the words read up to the next group, or to the end. The last one is the start of the word that the group stands in (`isCut`), and has the `()` of the reader for it. */
  read(read: readonly string[], isCut: boolean): void {
    const texts = isCut ? [...read.slice(0, -1), ...read.slice(-1).map((word) => word.replace(/\(\)$/, ''))] : read
    const [first, ...rest] = texts
    if (this.behind === 'word' && first !== undefined) this.words = withLast(this.words, (last) => ({ ...last, texts: [...last.texts.slice(0, -1), `${last.texts.at(-1) as string}${first}`] }))
    const own = this.behind === 'apart' ? texts : rest
    // A group that starts its word directly behind another one that ended has no text in front of it.
    const started = this.behind !== 'word' && isCut && texts.length === 0 ? [''] : own
    this.words = [...this.words, ...started.map((text) => ({ texts: [text], groups: [] }))]
  }

  /** The same words with each text changed. */
  changed(change: (text: string) => string): WordsWithGroups {
    const made = new WordsWithGroups()
    made.words = this.words.map(({ texts, groups }) => ({ texts: texts.map(change), groups: groups.map(change) }))
    return made
  }

  /** Adds the group that ended: what stands in it, and whether text follows it directly. */
  close(group: string, isFollowed: boolean): void {
    this.words = withLast(this.words, ({ texts, groups }) => ({ texts: [...texts, ''], groups: [...groups, group] }))
    this.behind = isFollowed ? 'word' : 'apart'
  }
}

/** Words of the shell that a group stands behind as names or patterns: what follows that group is a command of its own. */
const HEADS = new Set(['case', 'for', 'foreach', 'select'])
/** Commands that take a list (`typeset a=(b c)`): behind any other one, `a=(b)` is a word with a group. */
const DECLARES = new Set(['declare', 'export', 'float', 'integer', 'local', 'private', 'readonly', 'typeset'])

/** Where the command starts behind the words of the shell's syntax in front of it. */
function placeOfCommand(words: readonly string[]): number {
  let at = 0
  for (;;) {
    const word = words[at] ?? ''
    // A command follows the name of a function (`function name`) one word later.
    if (word === 'function') at += 2
    else if (BEFORE_A_COMMAND.has(word) || word === 'coproc' || word === 'nocorrect' || (word === '-p' && words[at - 1] === 'time')) at += 1
    else return at
  }
}

/** Whether the shell reads a group in this command as names or patterns of its own, with another command behind it. */
export function isHead(words: readonly string[], quoted: ReadonlySet<number>): boolean {
  const at = placeOfCommand(words)
  return !quoted.has(at) && HEADS.has(words[at] ?? '')
}

/** A group that is a choice of names, or a mark that reads like one: no quote, no blank, no group in it. */
const IS_CHOICE = /^[\w.\-/?*[\]|,]*$/

/**
 * A word with a group behind it: with nothing in the group's place, since it may only say which files are meant, and with each of its names. A sign in front that says how often the names stand there
 * (`?+!`), one behind (`isRepeated`) or a group that says more leaves a star. A comma of the group's own is any sign, since between the braces it would part two names.
 */
export function withGroup(front: string, group: string, isRepeated: boolean): string {
  if (/[?+!]$/.test(front)) return `${front.slice(0, -1)}*`
  // An `@` in front is a sign of the name too, unless the patterns of ksh are on.
  const stem = front.replace(/@$/, '{,@}')
  return isRepeated || !IS_CHOICE.test(group) ? `${stem}*` : `${stem}{,${group.replaceAll(',', '?').replaceAll('|', ',')}}`
}

/** Whether the words are those of a loop up to its list (`for name in …`): a group behind them is a part of a word of the list. */
export function isListOfLoop(words: readonly string[]): boolean {
  const at = placeOfCommand(words)
  // The name of the variable may be `in` too, so the list is looked for behind it.
  return words[at] !== 'case' && words.indexOf('in', at + 2) !== -1
}

/** Whether the command is one that takes lists for the names it is given. */
export const declares = (words: readonly string[]): boolean => DECLARES.has(words.find((one) => !BEFORE_A_COMMAND.has(one) && one !== 'builtin' && one !== 'command') ?? '')
