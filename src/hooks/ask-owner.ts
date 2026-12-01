import { ASKS, FILED, WAITS } from './ask-owner-marks.ts'

/**
 * A lead asks the owner through Agency's requests (the inbox), and uses chat only to tell. At `Stop`, the lead's last message is read for a sentence that asks
 * the owner to decide, approve or answer; one that does is stopped once, with what to do instead. A message that only reports is never stopped, and neither is
 * a sentence that is about a request already filed (it names its id, `ask_owner`, or the inbox). The marks are words in the languages the team writes in,
 * so this is a deterrent that errs toward letting a message through: a miss costs one more message in chat, a false stop costs one more turn.
 */

/** The sentences of a message: split at the end of a sentence and at a line; code blocks and quoted lines are left out (they show something, they do not ask). */
function sentencesOf(message: string): readonly string[] {
  const withoutCode = message.replace(/```[\s\S]*?```/g, '\n').replace(/`[^`\n]*`/g, ' ')
  return withoutCode
    .split('\n')
    .filter((line) => !/^\s*>/.test(line))
    .flatMap((line) => line.split(/(?<=[\u3002\uff01\uff1f!?])|(?<=\.)\s+/))
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '')
}

/**
 * The first sentence of a message that asks the owner to decide, approve or answer (cut to 160 characters), or null when none does. A sentence that names a
 * request already filed does not ask; and in a message that names one, a sentence that only says the lead waits is the report of that request.
 */
export function askingSentence(message: string): string | null {
  const sentences = sentencesOf(message)
  const hasFiled = sentences.some((sentence) => FILED.test(sentence))
  const found = sentences.find((sentence) => !FILED.test(sentence) && (ASKS.some((pattern) => pattern.test(sentence)) || (!hasFiled && WAITS.some((pattern) => pattern.test(sentence)))))
  return found === undefined ? null : found.slice(0, 160)
}

/** What the lead is told when its last message asks the owner in chat. */
export function chatAskReason(sentence: string): string {
  return [
    `scrum-harness: your last message asks the owner to decide or answer in chat ("${sentence}"). Chat only tells; a question or an approval goes through Agency, where it reaches the owner's inbox and stays there until it is answered.`,
    "First check whether it was decided already: a closed decision issue, a request that was answered (`scrum request list --all`), the issue's comments. If it was, say so and go on. If it is an operational call, decide it yourself and tell the owner what you decided.",
    'Otherwise file it with `ask_owner` (or `scrum request add --from <you>`, JSON on stdin; `scrum request` prints the seven points of an explanation a stranger can decide from), and tell the owner in chat only that you filed it, in one line, with the request id.',
  ].join('\n')
}
