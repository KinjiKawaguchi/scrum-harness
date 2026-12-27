import type { SimpleCommand } from './shell-words.ts'

/** The pipes of a line: which commands print into the pipe that a command reads. */

/** The words that end a part of a line whose commands all print into the same pipe, and no word at all (a redirection behind such a part). */
const ENDS_A_PART = new Set(['}', 'done', 'fi', 'esac', 'end', ''])

/** Whether a command stands in a substitution of another one: it does not print into the pipe of that one. */
export const isInside = (inner: SimpleCommand, outer: SimpleCommand): boolean => /[sb]$/.test(inner.scope?.[outer.scope?.length ?? 0] ?? '')
const isBeside = (one: SimpleCommand, other: SimpleCommand): boolean => (one.scope ?? []).join('/') === (other.scope ?? []).join('/')

/** The commands that print into the pipe that the command at a place reads, nearest first, and the place of the first command that is not one of them. */
export function pipeBefore(commands: readonly SimpleCommand[], at: number): { readonly pipe: readonly SimpleCommand[]; readonly before: number } {
  const command = commands[at] as SimpleCommand
  const pipe: SimpleCommand[] = []
  let before = at - 1
  for (; before >= 0; before -= 1) {
    const one = commands[before] as SimpleCommand
    if (isInside(one, command)) continue
    if (one.isPiped !== true || !isBeside(one, command) || ENDS_A_PART.has(one.words[0] ?? '')) break
    pipe.push(one)
  }
  return { pipe, before }
}

/**
 * Whether the command at a place reads a pipe: one in front of it or of a group that it stands in, or one of the command whose words it was read out of. zsh reads such a pipe along with a
 * text or a file that is redirected into the command, so an input of its own is not all that a command may read.
 */
export function isPipedTo(commands: readonly SimpleCommand[], at: number): boolean {
  const { pipe, before } = pipeBefore(commands, at)
  return commands[at]?.isFedByPipe === true || pipe.length > 0 || commands[before]?.isPiped === true
}
