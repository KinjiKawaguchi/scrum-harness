import { talkOf, DEFAULT_TALK_CUSTODY, type TalkConfig } from './config.ts'
import type { RuntimeDeps } from './handle.ts'
import type { ConversationFeed, ConversationRequest, MessageRequest, RuntimeError, RuntimeInput } from './types.ts'
import { verifiedDefinition } from '../talk/definition.ts'
import { clearDefinitionRefused, feedDefinitionRefused, noteDefinitionRefused } from '../talk/definition-refusal.ts'
import { participantOf } from '../talk/target.ts'
import { readAgentMessage } from '../talk/agent-store.ts'
import { createMessage, expireDue, isMessageId, prune, raiseHighestVersion, readDefinitions, readFeed, readHighestVersion, readMessage, withStoreLock, writeDefinition, type StoredMessage } from '../talk/store.ts'
import { MESSAGE_LIFETIME_MS, verifyMessage } from '../talk/verify.ts'

/** A member id, as it is printed in the frame an agent reads. */
const MEMBER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const refusal = (status: number, message: string): RuntimeError => ({ status, message })
type Answer<T> = { readonly result: T } | { readonly error: RuntimeError }

/** Keeps the definition a message was verified against, when it is newer than the one kept, so that delivery can verify the message again. */
function keepDefinition(dir: string, definition: unknown, version: number, now: Date): void {
  if (version >= readHighestVersion(dir)) writeDefinition(dir, version, definition, now)
}

/** Settles what has run past its time. It is a help: a store that cannot be written now does not stop the call. */
function settleExpired(dir: string, now: Date): void {
  try {
    expireDue(dir, now)
  } catch {
    // The next call tries again, and delivery never delivers an expired message whether or not this entry was written.
  }
}

const idOf = (signed: Record<string, unknown>): string | null => {
  const body = signed.body as { id?: unknown } | null
  return typeof body === 'object' && body !== null && isMessageId(body.id) ? body.id : null
}

type RefusalScope = { readonly dir: string; readonly talk: TalkConfig; readonly highestVersion: number; readonly earlier: readonly unknown[] }

/**
 * What a refused message says of the definition the node holds. Refused for it: every message is refused while it does not verify, so the lead is told and the
 * sender's app reads the refusal in the feed. Refused for another reason: the note goes when the definition that came with it verifies, so it does not stand
 * after the node holds a good one again.
 */
function noteRefusal(request: MessageRequest, reason: string, scope: RefusalScope, deps: RuntimeDeps): void {
  const { dir, talk, highestVersion, earlier } = scope
  if (reason === 'definition') {
    noteDefinitionRefused(dir, request.definition, highestVersion, deps.now, true)
    feedDefinitionRefused(dir, deps.config, request.signed, talk.owner, deps.now)
    return
  }
  try {
    if (verifiedDefinition(request.definition, talk.rootKey, highestVersion, earlier)?.org === talk.org) clearDefinitionRefused(dir)
  } catch {
    // The next verified view or message clears it.
  }
}

/**
 * The `message` op: the owner's message for an agent. The harness checks the device signature itself (talk/verify.ts); only a message it has verified is
 * stored, as `queued`, until a hook or the watch puts it into the agent's session. `{}` means the harness has it, never that the agent has read it. The same
 * id again answers `{}` and changes nothing, whatever the state of the first. A refusal is a 400 whose message is one reason word, and never holds the text.
 */
export function message(request: MessageRequest, deps: RuntimeDeps): Answer<Record<string, never>> {
  const talk = talkOf(deps.config)
  if (talk === null) return { error: refusal(404, 'this runtime takes no messages') }
  // The team is pinned: a call about another team, or a message signed for another team, is not this harness's.
  if (request.org !== talk.org || request.team !== talk.team) return { error: refusal(404, 'this runtime is not that org and team') }
  const dir = deps.p.talk
  settleExpired(dir, deps.now)
  const id = idOf(request.signed)
  if (id !== null && readMessage(dir, id) !== null) return { result: {} }
  const highestVersion = readHighestVersion(dir)
  const earlier = readDefinitions(dir)
  const verdict = verifyMessage(request.signed, request.definition, {
    rootKey: talk.rootKey, owner: talk.owner, custody: talk.custody ?? DEFAULT_TALK_CUSTODY, org: talk.org, team: talk.team, highestVersion, earlier, now: deps.now,
  })
  if (!verdict.ok) {
    noteRefusal(request, verdict.reason, { dir, talk, highestVersion, earlier }, deps)
    return { error: refusal(400, verdict.reason) }
  }
  clearDefinitionRefused(dir)
  const { message: verified } = verdict
  if ((request.by !== undefined && request.by !== verified.by) || !MEMBER_ID.test(verified.by)) return { error: refusal(400, 'malformed') }
  const participant = participantOf(deps.config, verified.to)
  if (participant === null) return { error: refusal(404, 'no agent of this team takes messages at that target') }
  const stored: StoredMessage = {
    id: verified.id, to: verified.to, participant, at: verified.at, expiresAt: new Date(Date.parse(verified.at) + MESSAGE_LIFETIME_MS).toISOString(),
    by: verified.by, signed: request.signed, definitionVersion: verdict.definitionVersion, state: 'queued',
  }
  keepDefinition(dir, request.definition, verdict.definitionVersion, deps.now)
  // The id is in one set with the agent messages' (agent-store.ts): the check and the creation are one step under the store's lock, which the op `agentMessage` takes too.
  const locked = withStoreLock(dir, () => {
    if (readAgentMessage(dir, stored.id) === null) createMessage(dir, stored)
  })
  if (!locked) return { error: refusal(503, 'the message store is busy; ask again') }
  raiseHighestVersion(dir, verdict.definitionVersion)
  prune(dir, deps.now)
  return { result: {} }
}

const CURSOR_PREFIX = 'c'

/** The sequence number a cursor names: 0 (from the oldest entry) for one that is not ours, so a cursor the harness no longer knows is answered from the start. */
function seqOf(cursor: string | undefined): number {
  if (cursor === undefined || !/^c\d{1,15}$/.test(cursor)) return 0
  return Number(cursor.slice(CURSOR_PREFIX.length))
}

/** The `conversation` op: what became of the messages, and the agent's replies, for the whole team, after a cursor. */
export function conversation(request: ConversationRequest, deps: RuntimeDeps): Answer<ConversationFeed> {
  if (talkOf(deps.config) === null) return { error: refusal(404, 'this runtime takes no messages') }
  settleExpired(deps.p.talk, deps.now)
  const after = seqOf(request.after)
  const newer = readFeed(deps.p.talk).filter((entry) => entry.seq > after)
  const page = newer.slice(0, request.limit)
  const last = page.at(-1)?.seq ?? after
  const entries = page.map(({ seq: _seq, ...entry }) => entry)
  return { result: { org: request.org, team: request.team, entries, cursor: `${CURSOR_PREFIX}${last}`, truncated: newer.length > page.length } }
}

/**
 * Raises the highest org definition version the harness has verified, from the definition the node passes on every `view` call (the node reads its copy
 * anyway, so this costs it nothing). Between messages that value would otherwise lag, and a version from before a device was removed could still be
 * passed with a message. The stored value is a file the agents' user can write too, so this is a deterrent against a replayed version, not a boundary.
 * It never fails the call it rides on.
 */
export function noteDefinition(request: RuntimeInput, deps: RuntimeDeps): void {
  const talk = talkOf(deps.config)
  if (talk === null || request.op !== 'view' || !('definition' in request) || request.definition === undefined) return
  try {
    const highest = readHighestVersion(deps.p.talk)
    const definition = verifiedDefinition(request.definition, talk.rootKey, highest, readDefinitions(deps.p.talk))
    if (definition === null || definition.org !== talk.org) {
      noteDefinitionRefused(deps.p.talk, request.definition, highest, deps.now, false)
      return
    }
    clearDefinitionRefused(deps.p.talk)
    keepDefinition(deps.p.talk, request.definition, definition.version, deps.now)
    raiseHighestVersion(deps.p.talk, definition.version)
  } catch {
    // The next view call brings it again.
  }
}
