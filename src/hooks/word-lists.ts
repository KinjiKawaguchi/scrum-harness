import type { SimpleCommand } from './shell-words.ts'

/**
 * The words that a line gives a variable in parentheses: `a=(…)`, `a+=(…)`, `a[1,2]=(…)`. The shells take a line break between two of them for a blank, and zsh a `;` too. The reader ends a command there.
 * The words of a loop (`for x (…)`) are no such list: the shell gives them out one by one, and no command gets them together.
 */
export type WordList = {
  /** The variable that takes the words. */
  readonly name: string
  /** How many parentheses are open around the words. */
  readonly open: number
  readonly words: string[]
  readonly expanding: number[]
  readonly filled: number[]
}

const NAME_OF_LIST = /^([A-Za-z_]\w*)(?:\[.*\])?\+?=$/s

/** The variable that takes what stands in the parenthesis which `word` is joined to: none where it opens no list. */
export const nameOfList = (word: string): string | undefined => NAME_OF_LIST.exec(word)?.[1]

export function addToList(list: WordList, word: string, { isExpanding, isFilled }: { readonly isExpanding: boolean; readonly isFilled: boolean }): void {
  if (isExpanding) list.expanding.push(list.words.length)
  if (isFilled) list.filled.push(list.words.length)
  list.words.push(word)
}

/**
 * Puts the words of a list among the commands as one more, behind those that it was cut into, and says which variable takes them. A list that one command holds is read as it stands, and so is one
 * without words. Where the last one hands its output on, this one does too, so that the next command is still given it.
 */
export function closeList(out: SimpleCommand[], { name, words, expanding, filled }: WordList, scope: readonly string[]): void {
  const last = out.at(-1)
  if (words.length === 0 || (last?.scope?.length === scope.length && last.words.length === words.length)) return
  out.push({ words, redirects: [], ...(expanding.length === 0 ? {} : { expanding }), ...(filled.length === 0 ? {} : { filled }), ...(last?.isPiped === true ? { isPiped: true } : {}), scope, fills: name })
}
