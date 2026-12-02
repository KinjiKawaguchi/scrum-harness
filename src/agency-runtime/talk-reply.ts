import { talkOf } from './config.ts'
import { actorProblem } from './actor.ts'
import type { RuntimeDeps } from './handle.ts'
import type { RuntimeError, TalkReplyRequest } from './types.ts'
import { recheckerFor } from '../talk/recheck.ts'
import { looksSecret } from '../talk/secrets.ts'
import { answerEntryId, appendFeedHeld, isAnswered, markHeldAnswer, markReplied, readMessage, withStoreLock } from '../talk/store.ts'
import { hasHiddenCharacter, MAX_TEXT_CHARACTERS } from '../talk/text-rule.ts'

type Reply = { readonly held?: true }
type Answer = { readonly result: Reply } | { readonly error: RuntimeError }
const refusal = (status: number, message: string): { readonly error: RuntimeError } => ({ error: { status, message } })

/** Records the reply to one message. The caller holds the store's lock. */
function record(request: TalkReplyRequest, text: string, deps: RuntimeDeps): Answer {
  const { p, config, now } = deps
  const message = readMessage(p.talk, request.inReplyTo)
  if (message === null) return refusal(404, 'no such message')
  if (message.participant !== request.from) return refusal(403, 'the message was not given to this participant')
  if (message.state !== 'delivered') return refusal(409, 'the message has not been delivered to the agent')
  // An answer that was held does not count: the agent may write the message again (and a rewrite is held by the same check as any answer).
  if (isAnswered(message)) return refusal(409, 'the message has been answered already')
  // A record and a marker are files an agent can write, so the owner's signature is verified again, as it was at delivery (not as of now: a long turn must not make it too old), and the member the entry names is the one the verified message names, never a field of the record.
  const verdict = recheckerFor(config, p.talk, now)?.(message, request.from, new Date(message.deliveredAt ?? now))
  if (verdict?.ok !== true) return refusal(404, 'no such message')
  const held = looksSecret(text)
  appendFeedHeld(p.talk, { id: answerEntryId(message), at: now.toISOString(), kind: held ? 'held' : 'reply', member: verdict.message.by, participant: request.from, inReplyTo: [message.id], ...(held ? {} : { text }) })
  if (held) markHeldAnswer(p.talk, message, now)
  else markReplied(p.talk, message, now)
  return { result: held ? { held: true } : {} }
}

/**
 * The `talkReply` op: the agent's own answer to a message of the owner, written through the node's MCP server. It makes the entry the `Stop` hook makes
 * (src/talk/reply.ts), by the same rules: only a message delivered to this participant and not answered yet, whose signature is verified again; a text that looks
 * as if it holds a secret is held (an entry of the kind `held` with no text, and `{ held: true }` back, so the agent knows its words did not go). The message's
 * turn is spent, so `Stop` does not answer it again. It differs in two ways: a text with a character the rule refuses, or over 4,000 characters, is refused
 * and not cut (the agent can write it again, which it cannot at `Stop`), and one reply answers one message. A reply is never a decision.
 * A refusal says the reason in one line and never holds the text.
 */
export function talkReply(request: TalkReplyRequest, deps: RuntimeDeps): Answer {
  const talk = talkOf(deps.config)
  if (talk === null) return refusal(404, 'this runtime takes no messages')
  if (request.org !== talk.org || request.team !== talk.team) return refusal(404, 'this runtime is not that org and team')
  const actor = actorProblem(deps.config, request.from)
  if (actor !== null) return { error: actor }
  const text = request.text.trim()
  if (text === '' || [...text].length > MAX_TEXT_CHARACTERS) return refusal(400, `text must be 1 to ${MAX_TEXT_CHARACTERS} characters`)
  if (hasHiddenCharacter(text)) return refusal(400, 'the text holds a character that is not allowed (a control or invisible character)')
  let answer: Answer = refusal(503, 'the message store did not answer')
  const locked = withStoreLock(deps.p.talk, () => {
    answer = record(request, text, deps)
  })
  return locked ? answer : refusal(503, 'the message store is busy; try again')
}
