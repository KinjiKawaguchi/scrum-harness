/**
 * What the hooks do for a session's timeline (launch.mcp.timeline). A hook event's changes are queued before the hook returns, so that their `seq` follows
 * the order in which the agent acted, and are sent by a process of their own, so that no hook waits for the node.
 */
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import type { TimelineSender } from '../ports/timeline.ts'
import type { Paths } from '../store.ts'
import { resolveIdentity, roleOf } from '../team/identity.ts'
import { baseName } from '../usage/attribution.ts'
import { changesOf, type HookEventInput } from './changes.ts'
import { emptyQueue, queued, queuePath, readQueue, updateQueue, type Queue } from './queue.ts'
import { drain } from './send.ts'

export type TimelineSession = { readonly sessionId: string; readonly name: string }

/** How long a sender waits before its first batch, so that the changes of a burst of calls go in one. */
const GATHER_MS = 1000
const KEPT_MS = 30 * 24 * 60 * 60 * 1000

/** A session's id as the node takes it, which is also the name of its files. */
const isSessionId = (id: string): boolean => /^[a-z0-9-]{1,64}$/.test(id)

/**
 * While the session waits, its turn has ended, or its steps are to be started again, `bin/scrum` asks node about its next call, which is when it is at work
 * again. Written under the queue's lock, so that the mark never says what an earlier change of the queue said.
 */
function markRest(dir: string, sessionId: string, queue: Queue): void {
  const mark = join(dir, `${sessionId}.rest`)
  if (queue.told.isWaiting || queue.told.isPaused || queue.told.isStopped) writeFileSync(mark, '')
  else rmSync(mark, { force: true })
}

/** Queues what one event changes. Gives whether there is something to send. */
export function noteTimeline(dir: string, session: TimelineSession, event: string, input: HookEventInput, now: Date): boolean {
  if (!isSessionId(session.sessionId)) return false
  const path = queuePath(dir, session.sessionId)
  const written = updateQueue(path, (kept) => {
    // A timeline begins with a call that says something: the start and the end of a session that never said anything are not sent.
    if (kept === null && event !== 'PostToolUse') return null
    const before = kept ?? emptyQueue(session.name)
    const turned = changesOf(event, input, before.told)
    const next = turned.changes.length === 0 && turned.told === before.told ? null : queued(before, turned, now)
    // Also when nothing changed: a mark that does not fit the queue is put right.
    markRest(dir, session.sessionId, next ?? before)
    return next
  })
  return ((written ?? readQueue(path))?.pending.length ?? 0) > 0
}

export type TimelineHook = {
  /** The folders the hook writes by: the state folder's, or a team's drop folder (`hooks/from-copy.ts`) */
  readonly p: Paths
  readonly config: Config
  readonly sessions: Pick<Ports, 'sessions'>['sessions']
  readonly now: Date
  /** Starts the process that sends what waits */
  readonly send: (sessionId: string) => void
}

/** The hook of one event of a session: it queues what the event changes, for a lead or a member of the team, and has it sent. */
export function noteSessionTimeline({ p, config, sessions, now, send }: TimelineHook, event: string, input: Readonly<Record<string, unknown>>): void {
  const sessionId = typeof input.session_id === 'string' ? input.session_id : ''
  const identity = sessionId === '' ? null : resolveIdentity(p, sessionId, now, config, sessions)
  const role = identity === null ? null : roleOf(identity.name, config)
  if (identity === null || (role !== 'techlead' && role !== 'member')) return
  const session = { sessionId: identity.sessionId, name: baseName(identity.name) }
  if (noteTimeline(p.timeline, session, event, input, now)) send(session.sessionId)
}

/** Says once that the node's program cannot take a timeline, however many sessions find it out. */
function sayOnce(dir: string, report: (text: string) => void): void {
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'unsupported'), '', { flag: 'wx' })
  } catch {
    return
  }
  report('launch.mcp.timeline is on, but the agency program has no `timeline send`: timelines are not sent until it is updated')
}

/** Removes the files of sessions not heard of for 30 days, which the node has forgotten too. */
function sweep(dir: string, now: Date): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (/\.(json|rest)$/.test(name) && now.getTime() - statSync(path).mtimeMs > KEPT_MS) rmSync(path, { force: true })
  }
}

export function sendTimeline(dir: string, sessionId: string, send: TimelineSender, report: (text: string) => void, gatherMs: number = GATHER_MS): void {
  if (!isSessionId(sessionId)) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, gatherMs)
  if (drain(queuePath(dir, sessionId), sessionId, send) === 'unsupported') sayOnce(dir, report)
  sweep(dir, new Date())
}
