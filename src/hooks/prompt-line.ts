import { printable } from '../talk/text-rule.ts'

/** The longest line of a permission prompt that is kept. */
export const PROMPT_LINE_MAX = 200

/**
 * What a permission prompt asks, as the first line of the message of its `Notification` ("Claude needs your permission to use Bash"): the first line that holds
 * something, cut at 200 characters, with every hidden character shown as `?`. Only that line is kept, never the rest of the message, which can carry the arguments
 * of the call. Null when the message is not text or has no line.
 */
export function promptLineOf(input: Readonly<Record<string, unknown>>): string | null {
  const message = input.message
  if (typeof message !== 'string') return null
  const line = message.split(/\r?\n/).map((one) => one.trim()).find((one) => one !== '')
  return line === undefined ? null : printable(line, PROMPT_LINE_MAX)
}
