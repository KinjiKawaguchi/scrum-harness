import type { SimpleCommand } from './shell-words.ts'

/** How far a shell line has been read, and the commands found so far. */
export class Reader {
  readonly source: string
  index = 0
  readonly out: SimpleCommand[] = []
  depth: number
  isTooDeep = false
  scope: readonly string[] = []
  count = 0
  constructor(source: string, depth = 0) {
    this.source = source
    this.depth = depth
  }
}

/** The index of the backtick that closes one opened before `from`, or -1: one after a backslash does not. */
export function backtickEnd(source: string, from: number): number {
  for (let index = from; index < source.length; index += source[index] === '\\' ? 2 : 1) if (source[index] === '`') return index
  return -1
}

/** What a shell reads between backticks: a backslash in front of a backtick, a backslash or a dollar is taken off. */
export const unescaped = (inner: string): string => inner.replace(/\\([`\\$])/g, '$1')
