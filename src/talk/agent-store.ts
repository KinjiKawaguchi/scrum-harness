import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_MESSAGE_LIFETIME_MS, type AgentMessageInput } from './agent-message.ts'
import { hashOf, isMessageId, KEEP_ENTRIES, KEEP_MS, queuedMarker, syncQueuedMarker, withStoreLock } from './store.ts'

/**
 * The store of agent messages (agency#1373), apart from the owner's messages: `<talk>/agent-messages/<id>.json` holds a message and its state, and
 * `<talk>/agent-inbox/<participant hash>/<id>` is an empty marker while it is queued. They share the queued marker (`talk/queued`) and the store's lock, so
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

/** Takes a message out of its participant's inbox and sets its new state. The caller holds the store's lock. */
export function settleAgentMessage(dir: string, message: StoredAgentMessage, change: Partial<StoredAgentMessage> & { readonly state: 'delivered' | 'expired' | 'refused' }): void {
  const path = messagePath(dir, message.id)
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ ...message, ...change })}\n`, { mode: 0o600 })
  renameSync(tmp, path)
  rmSync(join(agentInboxOf(dir, message.participant), message.id), { force: true })
  syncQueuedMarker(dir)
}

/** The queued messages of a participant, oldest first (by the time written, then by id). */
export function queuedAgentMessages(dir: string, participant: string): readonly StoredAgentMessage[] {
  const inbox = agentInboxOf(dir, participant)
  if (!existsSync(inbox)) return []
  return readdirSync(inbox)
    .filter(isMessageId)
    .flatMap((id) => readAgentMessage(dir, id) ?? [])
    .filter((message) => message.state === 'queued')
    .toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
}

/** What a message that is queued past its time is settled as. */
export const isPastExpiry = (message: Pick<StoredAgentMessage, 'expiresAt'>, now: Date): boolean => Date.parse(message.expiresAt) <= now.getTime()

/** The latest time a message may be put into a session, from the time the sender's node took it: no later than an hour after. */
export const latestExpiry = (at: string): number => Date.parse(at) + AGENT_MESSAGE_LIFETIME_MS

/** Settles every queued message that is past its time as expired, for all participants. A help: a store that cannot be written now does not stop the call. */
export function expireAgentMessages(dir: string, now: Date): void {
  try {
    const folder = join(dir, 'agent-inbox')
    if (!existsSync(folder)) return
    const due = readdirSync(folder).flatMap((hash) =>
      readdirSync(join(folder, hash)).filter(isMessageId).flatMap((id) => readAgentMessage(dir, id) ?? []).filter((message) => message.state === 'queued' && isPastExpiry(message, now)),
    )
    if (due.length === 0) return
    withStoreLock(dir, () => due.forEach((message) => settleAgentMessage(dir, message, { state: 'expired' })))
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
