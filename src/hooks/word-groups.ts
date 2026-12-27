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
/** What a group stands in: a word of the command, or the file of a redirection. */
export type CutIn = 'word' | 'file'

const withLast = (words: readonly GroupedWord[], change: (last: GroupedWord) => GroupedWord): readonly GroupedWord[] => [...words.slice(0, -1), ...words.slice(-1).map(change)]

export class WordsWithGroups {
  words: readonly GroupedWord[] = []
  /** What the text directly behind the last group belongs to: none is read yet, or the group ended its word (`apart`). */
  private behind: CutIn | 'apart' = 'apart'

  /** Whether what stands directly behind the last group still belongs to the file of a redirection. */
  get isInFile(): boolean {
    return this.behind === 'file'
  }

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

  /** Adds the group that ended: what stands in it, what it stands in, and whether text follows it directly. */
  close(group: string, cutIn: CutIn, isFollowed: boolean): void {
    if (cutIn === 'word') this.words = withLast(this.words, ({ texts, groups }) => ({ texts: [...texts, ''], groups: [...groups, group] }))
    this.behind = isFollowed ? cutIn : 'apart'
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

/** Whether the command is one that takes lists for the names it is given. */
export const declares = (words: readonly string[]): boolean => DECLARES.has(words.find((one) => !BEFORE_A_COMMAND.has(one) && one !== 'builtin' && one !== 'command') ?? '')
