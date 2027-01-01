import { agentCheckOf, talkOf } from './config.ts'
import type { RuntimeDeps } from './handle.ts'
import type { AgentMessageRequest, RuntimeError } from './types.ts'
import { checkAgentMessage } from '../talk/agent-message.ts'
import { createAgentMessage, expireAgentMessages, latestExpiry, pruneAgentMessages, readAgentMessage } from '../talk/agent-store.ts'
import { readMessage, withStoreLock } from '../talk/store.ts'
import { participantOf } from '../talk/target.ts'

const refusal = (status: number, message: string): RuntimeError => ({ status, message })
type Answer<T> = { readonly result: T } | { readonly error: RuntimeError }

/** How far past `at` plus an hour an `expiresAt` may be: a clock's rounding, not a longer life. */
const EXPIRY_SLACK_MS = 1000

/**
 * The `agentMessage` op (agency#1373): a message from an agent of another team of the org, which the node read back from the sender's team's node and checked.
 * No one signed it, so the harness has nothing of its own to check it against; it checks the shape, that it is for this org and team and for an agent of this
 * team, and that it has not expired, and stores it as `queued` until a hook or the watch puts it into the agent's session as a colleague's words, never the
 * owner's. `{}` means the harness has it, never that the agent has read it. The same id again answers `{}` and changes nothing. A refusal is a 400 whose message
 * is one reason word and never holds the text, and the node does not retry it.
 */
export function agentMessage(request: AgentMessageRequest, deps: RuntimeDeps): Answer<Record<string, never>> {
  const talk = talkOf(deps.config)
  if (talk === null || agentCheckOf(deps.config) === null) return { error: refusal(404, 'this runtime takes no agent messages') }
  if (request.org !== talk.org || request.team !== talk.team) return { error: refusal(404, 'this runtime is not that org and team') }
  const checked = checkAgentMessage(request.message)
  if (!checked.ok) return { error: refusal(400, checked.reason) }
  const { message } = checked
  // The team is pinned: a message for another org or team is not this harness's.
  if (message.org !== talk.org || message.team !== talk.team) return { error: refusal(404, 'this runtime is not that org and team') }
  const expiresAt = Date.parse(request.expiresAt)
  if (Number.isNaN(expiresAt) || expiresAt > latestExpiry(message.at) + EXPIRY_SLACK_MS) return { error: refusal(400, 'malformed') }
  const dir = deps.p.talk
  expireAgentMessages(dir, deps.now)
  // One set of taken ids with the owner's messages: an id seen before, in whatever state, is answered as the first time was, even when it has expired since. The
  // check, the other checks that depend on the store, and the creation are one step under the store's lock, which the op `message` takes too, so an id that both
  // are given at once is kept by one. The node lets the id go on a 503 and tells it again, so a store that cannot be had now is not answered `{}`, which is a promise.
  const isTaken = (): boolean => readAgentMessage(dir, message.id) !== null || readMessage(dir, message.id) !== null
  let answer: Answer<Record<string, never>> = { error: refusal(503, 'the message store is busy; ask again') }
  withStoreLock(dir, () => {
    if (isTaken()) {
      answer = { result: {} }
      return
    }
    if (expiresAt <= deps.now.getTime()) {
      answer = { error: refusal(400, 'expired') }
      return
    }
    const participant = participantOf(deps.config, message.to)
    if (participant === null) {
      answer = { error: refusal(404, 'no agent of this team takes messages at that target') }
      return
    }
    createAgentMessage(dir, { ...message, participant, expiresAt: new Date(expiresAt).toISOString(), state: 'queued', storedAt: deps.now.toISOString() })
    answer = { result: {} }
  })
  if ('result' in answer) pruneAgentMessages(dir, deps.now)
  return answer
}
