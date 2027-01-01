import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import type { WaitReason } from './agent-check.ts'
import { AGENT_MESSAGE_LIFETIME_MS, type AgentMessageInput } from './agent-message.ts'
import { hashOf, isMessageId, KEEP_ENTRIES, KEEP_MS, queuedMarker, syncQueuedMarker, withStoreLock } from './store.ts'

/**
 * The store of agent messages (agency#1373), apart from the owner's messages: `<talk>/agent-messages/<id>.json` holds a message and its state, and
 * `<talk>/agent-inbox/<participant hash>/<id>` is an empty marker while it is queued, and after it expired or was refused until its addressee was told (agent-notice.ts). They share the queued marker (`talk/queued`) and the store's lock, so
 * that a hook starts node in the foreground for either, and a hook and a watch cannot both print one. Nothing here is a feed entry or a reply that is taken at
 * `Stop`: the node reads neither for an agent message, and an agent answers with its `message_agent` tool.
 */

export type AgentMessageState = 'queued' | 'delivered' | 'expired' | 'refused'

export type StoredAgentMessage = AgentMessageInput & {
  /** The participant of this team the message is for, from `to` */
  readonly participant: string
  /** When the runtime must have put it into the agent's session, or dropped it */
  readonly expiresAt: string
  readonly state: AgentMessageState
  readonly deliveredAt?: string
  /** One word, set with `refused`: why the node's record did not stand for the message (talk/agent-check.ts). Never the text. */
  readonly reason?: string
  readonly sessionId?: string
  /** When the harness stored it, by its own clock */
  readonly storedAt?: string
  /** Set when a look at the store left it unconfirmed: why, at the last look that said something else than the one before, and since when it waits. Never the text. */
  readonly waiting?: { readonly reason: WaitReason; readonly since: string }
  /** When the addressee was told that it waits, and when they were told that it expired or was refused: each is told once (agent-notice.ts) */
  readonly toldWaitingAt?: string
  readonly toldEndAt?: string
}

const messagePath = (dir: string, id: string): string => join(dir, 'agent-messages', `${id}.json`)
export const agentInboxOf = (dir: string, participant: string): string => join(dir, 'agent-inbox', hashOf(participant))

export function readAgentMessage(dir: string, id: string): StoredAgentMessage | null {
  if (!isMessageId(id)) return null
  try {
    const value = JSON.parse(readFileSync(messagePath(dir, id), 'utf8')) as StoredAgentMessage
    return value.id === id ? value : null
  } catch {
    return null
  }
}

/** Stores a queued message once; the same id again changes nothing, whatever its state (the file is made with an exclusive flag). */
export function createAgentMessage(dir: string, message: StoredAgentMessage): 'created' | 'exists' {
  mkdirSync(join(dir, 'agent-messages'), { recursive: true, mode: 0o700 })
  let descriptor: number
  try {
    descriptor = openSync(messagePath(dir, message.id), 'wx', 0o600)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'exists'
    throw error
  }
  try {
    writeSync(descriptor, `${JSON.stringify(message)}\n`)
  } finally {
    closeSync(descriptor)
  }
  mkdirSync(agentInboxOf(dir, message.participant), { recursive: true, mode: 0o700 })
  writeFileSync(join(agentInboxOf(dir, message.participant), message.id), '', { mode: 0o600 })
  writeFileSync(queuedMarker(dir), '', { mode: 0o600 })
  return 'created'
}

function writeAgentMessage(dir: string, message: StoredAgentMessage): void {
  const path = messagePath(dir, message.id)
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(message)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
}

const takeOutOfInbox = (dir: string, participant: string, id: string): void => rmSync(join(agentInboxOf(dir, participant), id), { force: true })

/**
 * Sets a message's new state. A delivered one leaves its participant's inbox; one that ended without being shown stays there until they were told, and the queued
 * marker is made anew, so that the next hook looks. The caller holds the store's lock.
 */
export function settleAgentMessage(dir: string, message: StoredAgentMessage, change: Partial<StoredAgentMessage> & { readonly state: 'delivered' | 'expired' | 'refused' }): void {
  writeAgentMessage(dir, { ...message, ...change })
  if (change.state === 'delivered') takeOutOfInbox(dir, message.participant, message.id)
  else writeFileSync(queuedMarker(dir), '', { mode: 0o600 })
  syncQueuedMarker(dir)
}

/** Keeps why a queued message was not confirmed. A watch looks every few seconds, so it is written only when the reason is another one. The caller holds the store's lock. */
export function noteWaiting(dir: string, message: StoredAgentMessage, reason: WaitReason, now: Date): void {
  if (message.waiting?.reason === reason) return
  writeAgentMessage(dir, { ...message, waiting: { reason, since: message.waiting?.since ?? message.storedAt ?? now.toISOString() } })
}

/** A message the node confirmed that did not fit this delivery waits for the next one, and no longer for the node. The caller holds the store's lock. */
export function forgetWaiting(dir: string, message: StoredAgentMessage): void {
  if (message.waiting === undefined) return
  const { waiting: _waiting, ...rest } = message
  writeAgentMessage(dir, rest)
}

/** Notes that the participant was told of a message that waits, or of one that ended without being shown, which then leaves their inbox. The caller holds the store's lock. */
export function markTold(dir: string, participant: string, message: StoredAgentMessage, now: Date): void {
  const at = now.toISOString()
  writeAgentMessage(dir, { ...message, ...(message.state === 'queued' ? { toldWaitingAt: at } : { toldEndAt: at }) })
  if (message.state !== 'queued') takeOutOfInbox(dir, participant, message.id)
  syncQueuedMarker(dir)
}

/** The messages in a participant's inbox, oldest first (by the time written, then by id): the queued ones, and those that ended without being shown and are not told yet. */
export function agentInboxMessages(dir: string, participant: string): readonly StoredAgentMessage[] {
  const inbox = agentInboxOf(dir, participant)
  if (!existsSync(inbox)) return []
  return readdirSync(inbox)
    .filter(isMessageId)
    .flatMap((id) => readAgentMessage(dir, id) ?? [])
    .toSorted((a, b) => String(a.at).localeCompare(String(b.at)) || a.id.localeCompare(b.id))
}

/** The queued messages of a participant, oldest first. */
export const queuedAgentMessages = (dir: string, participant: string): readonly StoredAgentMessage[] => agentInboxMessages(dir, participant).filter((message) => message.state === 'queued')

/** What a message that is queued past its time is settled as. */
export const isPastExpiry = (message: Pick<StoredAgentMessage, 'expiresAt'>, now: Date): boolean => Date.parse(message.expiresAt) <= now.getTime()

/** The latest time a message may be put into a session, from the time the sender's node took it: no later than an hour after. */
export const latestExpiry = (at: string): number => Date.parse(at) + AGENT_MESSAGE_LIFETIME_MS

/** Settles every queued message that is past its time as expired, for all participants, who are told of it at their next look (agent-notice.ts). A help: a store that cannot be written now does not stop the call. */
export function expireAgentMessages(dir: string, now: Date): void {
  try {
    const folder = join(dir, 'agent-inbox')
    if (!existsSync(folder)) return
    const due = readdirSync(folder).flatMap((hash) =>
      readdirSync(join(folder, hash)).filter(isMessageId).flatMap((id) => readAgentMessage(dir, id) ?? []).filter((message) => message.state === 'queued' && isPastExpiry(message, now)),
    )
    if (due.length === 0) return
    withStoreLock(dir, () => {
      // Another process may have delivered one since it was read.
      const still = due.flatMap(({ id }) => readAgentMessage(dir, id) ?? []).filter((message) => message.state === 'queued')
      still.forEach((message) => settleAgentMessage(dir, message, { state: 'expired' }))
    })
  } catch {
    // The next call tries again, and delivery never delivers an expired message whether or not it was settled.
  }
}

/** Drops what is older than 30 days, and the oldest beyond 1,000 messages. Called when the harness writes. */
export function pruneAgentMessages(dir: string, now: Date): void {
  const folder = join(dir, 'agent-messages')
  if (!existsSync(folder)) return
  const kept = readdirSync(folder).filter((name) => name.endsWith('.json')).flatMap((name) => readAgentMessage(dir, name.slice(0, -'.json'.length)) ?? [])
  const surplus = kept.toSorted((a, b) => b.at.localeCompare(a.at)).slice(KEEP_ENTRIES)
  const cut = now.getTime() - KEEP_MS
  kept.filter((message) => Date.parse(message.at) < cut || surplus.includes(message)).forEach((message) => {
    rmSync(messagePath(dir, message.id), { force: true })
    rmSync(join(agentInboxOf(dir, message.participant), message.id), { force: true })
  })
  syncQueuedMarker(dir)
}
