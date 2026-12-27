import { isRequestId } from '../requests/model.ts'
import { PRIORITIES } from '../board/priority.ts'
import { isMessageId } from '../talk/store.ts'
import { hasHiddenCharacter } from '../talk/text-rule.ts'
import { isSeenName } from './task-state.ts'
import type { PriorityChoice } from './bindings/PriorityChoice.js'
import type { WorkStatus } from './bindings/WorkStatus.js'
import { MAX_ACTIVITY_LIMIT, MAX_CONVERSATION_LIMIT, MAX_USAGE_DAYS, MAX_UTC_OFFSET_MINUTES, MIN_UTC_OFFSET_MINUTES, MOVE_STATUSES, RUNTIME_VERSION, type RuntimeDecision, type RuntimeError, type RuntimeInput } from './types.ts'

/** A decision's target: 1 to 120 ASCII letters, digits, and `.`, `_`, `#`, `-` (Agency's rule for an envelope's target). */
const TARGET = /^[A-Za-z0-9._#-]{1,120}$/
export const isTarget = (value: unknown): value is string => typeof value === 'string' && TARGET.test(value)
const PRIORITY_CHOICES = ['highest', 'high', 'medium', 'low', 'deferred', 'none'] as const
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/
/** An opaque cursor of the feed: letters, digits, `-` and `_`, at most 128 characters */
const CURSOR = /^[A-Za-z0-9_-]{1,128}$/
/** RFC 3339 in UTC, ending in Z, as the protocol's `Timestamp` */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/
/** GitHub rejects comment bodies above 65536 characters; stay well below so the added header fits. */
const MAX_TEXT_LENGTH = 60_000
/** A choice is the key of an option, so it is short. */
const MAX_CHOICE_LENGTH = 200
/** A participant's runtime name. */
const MAX_NAME_LENGTH = 80

type Obj = Record<string, unknown>
const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value)
const malformed = (message: string): RuntimeError => ({ status: 400, message })
/** A ticket's title: 1 to 200 characters once trimmed, no line break and no hidden character. */
const isTitle = (value: string): boolean => {
  const title = value.trim()
  return title !== '' && [...title].length <= 200 && !/[\r\n]/.test(title) && !hasHiddenCharacter(title)
}
/** The idempotency key of a write (agency#1502): 16 to 64 characters of `a-z`, `0-9` and `-`. Null counts as absent. */
const WRITE_ID = /^[a-z0-9-]{16,64}$/
const writeIdOf = (raw: Obj): { readonly writeId?: string } | RuntimeError => {
  const { writeId } = raw
  if (writeId === undefined || writeId === null) return {}
  return typeof writeId === 'string' && WRITE_ID.test(writeId) ? { writeId } : malformed('writeId must be 16 to 64 characters of a-z, 0-9 and "-"')
}
const isName = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= MAX_NAME_LENGTH
/** The fields of an `ask` that the harness reads, as they came; an absent or null one is left out. The command's rules check them (requests/model.ts). */
const ASK_FIELDS = ['to', 'kind', 'title', 'context', 'document', 'options', 'issue', 'blocks', 'explanation'] as const
const draftOf = (raw: Obj): Readonly<Record<string, unknown>> => Object.fromEntries(ASK_FIELDS.flatMap((field) => (raw[field] === undefined || raw[field] === null ? [] : [[field, raw[field]]])))

function parseDecision(raw: unknown): RuntimeDecision | RuntimeError {
  if (!isObj(raw)) return malformed('decision must be an object')
  const { kind, target, by, byParticipant, payload } = raw
  if (kind !== 'answer' && kind !== 'judge') return malformed('decision.kind must be "answer" or "judge"')
  if (typeof target !== 'string' || target === '') return malformed('decision.target must be a non-empty string')
  if (typeof by !== 'string' || !ID.test(by)) return malformed('decision.by must be an id')
  if (byParticipant !== undefined && !(typeof byParticipant === 'string' && byParticipant.trim() !== '' && byParticipant.length <= MAX_NAME_LENGTH)) return malformed('decision.byParticipant must be a name')
  if (!isObj(payload) || typeof payload.text !== 'string') return malformed('decision.payload.text must be a string')
  const choice = payload.choice
  if (choice !== undefined && typeof choice !== 'string') return malformed('decision.payload.choice must be a string')
  if (payload.text.length > MAX_TEXT_LENGTH || (choice?.length ?? 0) > MAX_CHOICE_LENGTH) return malformed('decision text or choice is too long')
  return { kind, target, by, ...(byParticipant === undefined ? {} : { byParticipant }), payload: { text: payload.text, ...(choice === undefined ? {} : { choice }) } }
}

/** The fields of `setStatus` and `assign`, beside those of every request. */
function parseTaskChange(raw: Obj, base: { readonly runtime: string; readonly org: string; readonly team: string }): RuntimeInput | RuntimeError {
  const { op, id, target, status, assignee, seen, by, byParticipant } = raw
  const isStatus = (value: unknown): value is WorkStatus => typeof value === 'string' && (MOVE_STATUSES as readonly string[]).includes(value)
  if (!isMessageId(id)) return malformed('id must be the 32 hexadecimal characters of an envelope id')
  if (!isTarget(target)) return malformed('target must be 1 to 120 ASCII letters, digits, ".", "_", "#", or "-"')
  if (!isObj(seen) || !isStatus(seen.status)) return malformed('seen must be the status and the assignee as they were seen')
  if (seen.assignee !== undefined && !(typeof seen.assignee === 'string' && isSeenName(seen.assignee))) return malformed('seen.assignee must be a name')
  if (typeof by !== 'string' || !ID.test(by)) return malformed('by must be an id')
  if (byParticipant !== undefined && !isName(byParticipant)) return malformed('byParticipant must be a name')
  const common = { ...base, id, target, seen: { status: seen.status, ...(typeof seen.assignee === 'string' ? { assignee: seen.assignee } : {}) }, by, ...(byParticipant === undefined ? {} : { byParticipant }) }
  if (op === 'setStatus') return isStatus(status) ? { ...common, op, status } : malformed(`status must be one of ${MOVE_STATUSES.join(', ')}`)
  if (assignee !== undefined && !(typeof assignee === 'string' && isSeenName(assignee))) return malformed('assignee must be a name, or left out')
  return { ...common, op: 'assign', ...(typeof assignee === 'string' ? { assignee } : {}) }
}

/** Reads the one JSON request the node writes to stdin. Anything that does not fit is a 400. */
export function parseRuntimeRequest(input: string): RuntimeInput | RuntimeError {
  let raw: unknown
  try {
    raw = JSON.parse(input)
  } catch {
    return malformed('stdin is not valid JSON')
  }
  if (!isObj(raw)) return malformed('the request must be a JSON object')
  if (raw.runtime !== RUNTIME_VERSION) return malformed(`runtime must be "${RUNTIME_VERSION}"`)
  if (typeof raw.org !== 'string' || !ID.test(raw.org)) return malformed('org must be an id')
  if (typeof raw.team !== 'string' || !ID.test(raw.team)) return malformed('team must be an id')
  const base = { runtime: RUNTIME_VERSION, org: raw.org, team: raw.team }
  if (raw.op === 'view') {
    if (raw.teamTurn !== undefined && typeof raw.teamTurn !== 'boolean') return malformed('teamTurn must be true or false')
    return { ...base, op: 'view', ...(raw.definition === undefined ? {} : { definition: raw.definition }), ...(raw.teamTurn === true ? { teamTurn: true } : {}), ...(raw.figures === undefined ? {} : { figures: raw.figures }), ...(raw.asOf === undefined ? {} : { asOf: raw.asOf }), ...(raw.needsMembersBelow === undefined ? {} : { needsMembersBelow: raw.needsMembersBelow }), ...(raw.ticketsElsewhere === undefined ? {} : { ticketsElsewhere: raw.ticketsElsewhere }) }
  }
  if (raw.op === 'describe' || raw.op === 'tickets' || raw.op === 'members' || raw.op === 'talkSettings') return { ...base, op: raw.op }
  if (raw.op === 'tokenUsage') {
    const days = raw.days
    const isDays = typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= MAX_USAGE_DAYS
    return isDays ? { ...base, op: 'tokenUsage', days } : malformed(`days must be a whole number from 1 to ${MAX_USAGE_DAYS}`)
  }
  if (raw.op === 'activity') {
    const { since, limit } = raw
    if (typeof since !== 'string' || !TIMESTAMP.test(since) || Number.isNaN(Date.parse(since))) return malformed('since must be a time such as 2026-11-24T12:00:00Z')
    const isLimit = typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= MAX_ACTIVITY_LIMIT
    return isLimit ? { ...base, op: 'activity', since, limit } : malformed(`limit must be a whole number from 1 to ${MAX_ACTIVITY_LIMIT}`)
  }
  if (raw.op === 'participantMetrics') {
    const { days, utcOffsetMinutes } = raw
    if (!(typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= MAX_USAGE_DAYS)) return malformed(`days must be a whole number from 1 to ${MAX_USAGE_DAYS}`)
    if (utcOffsetMinutes === undefined) return { ...base, op: 'participantMetrics', days }
    const isOffset = typeof utcOffsetMinutes === 'number' && Number.isInteger(utcOffsetMinutes) && utcOffsetMinutes >= MIN_UTC_OFFSET_MINUTES && utcOffsetMinutes <= MAX_UTC_OFFSET_MINUTES
    return isOffset ? { ...base, op: 'participantMetrics', days, utcOffsetMinutes } : malformed(`utcOffsetMinutes must be a whole number from ${MIN_UTC_OFFSET_MINUTES} to ${MAX_UTC_OFFSET_MINUTES}`)
  }
  if (raw.op === 'prioritize') {
    const { target, priority, by, byParticipant } = raw
    if (!isTarget(target)) return malformed('target must be 1 to 120 ASCII letters, digits, ".", "_", "#", or "-"')
    if (typeof priority !== 'string' || !(PRIORITY_CHOICES as readonly string[]).includes(priority)) return malformed(`priority must be one of ${PRIORITY_CHOICES.join(', ')}`)
    if (typeof by !== 'string' || !ID.test(by)) return malformed('by must be an id')
    if (byParticipant !== undefined && !(typeof byParticipant === 'string' && byParticipant.trim() !== '' && byParticipant.length <= MAX_NAME_LENGTH)) return malformed('byParticipant must be a name')
    return { ...base, op: 'prioritize', target, priority: priority as PriorityChoice, by, ...(byParticipant === undefined ? {} : { byParticipant }) }
  }
  if (raw.op === 'moveTicket') {
    const { target, status, from } = raw
    if (!isTarget(target)) return malformed('target must be 1 to 120 ASCII letters, digits, ".", "_", "#", or "-"')
    if (typeof status !== 'string' || !(MOVE_STATUSES as readonly string[]).includes(status)) return malformed(`status must be one of ${MOVE_STATUSES.join(', ')}`)
    if (!isName(from)) return malformed('from must be the name of a participant')
    return { ...base, op: 'moveTicket', target, status: status as WorkStatus, from }
  }
  if (raw.op === 'setStatus' || raw.op === 'assign') return parseTaskChange(raw, base)
  if (raw.op === 'createTicket') {
    const { id, target, title, priority, by, byParticipant } = raw
    if (!isMessageId(id)) return malformed('id must be the 32 hexadecimal characters of an envelope id')
    if (!isTarget(target)) return malformed('target must be 1 to 120 ASCII letters, digits, ".", "_", "#", or "-"')
    if (typeof title !== 'string' || !isTitle(title)) return malformed('malformed title')
    if (priority !== undefined && priority !== null && !(typeof priority === 'string' && (PRIORITIES as readonly string[]).includes(priority))) return malformed('malformed priority')
    if (typeof by !== 'string' || !ID.test(by)) return malformed('by must be an id')
    if (byParticipant !== undefined && !(typeof byParticipant === 'string' && byParticipant.trim() !== '' && byParticipant.length <= MAX_NAME_LENGTH)) return malformed('byParticipant must be a name')
    return { ...base, op: 'createTicket', id, target, title: title.trim(), ...(typeof priority === 'string' ? { priority } : {}), by, ...(byParticipant === undefined ? {} : { byParticipant }) }
  }
  if (raw.op === 'message') {
    // The node writes the signed document and the definition at the top level, beside `op`, and nowhere else: a `message` object is refused.
    if ('message' in raw) return malformed('the signed message and the definition go beside op, not inside a message object')
    const { signed, definition, by } = raw
    if (!isObj(signed)) return malformed('signed must be an object')
    if (by !== undefined && !(typeof by === 'string' && ID.test(by))) return malformed('by must be an id')
    return { ...base, op: 'message', signed, definition, ...(by === undefined ? {} : { by }) }
  }
  if (raw.op === 'applySettings') {
    const { settings, definition } = raw
    if (!isObj(settings)) return malformed('settings must be an object')
    return { ...base, op: 'applySettings', settings, definition }
  }
  if (raw.op === 'conversation') {
    const { after, limit } = raw
    if (after !== undefined && !(typeof after === 'string' && CURSOR.test(after))) return malformed('after must be a cursor: letters, digits, "-" and "_", at most 128')
    const { waitSeconds } = raw
    // The node may ask the runtime to hold the answer up to 15 seconds while a reply is awaited; the harness answers at once (see docs/agency-runtime.md).
    if (waitSeconds !== undefined && !(typeof waitSeconds === 'number' && Number.isInteger(waitSeconds) && waitSeconds >= 0 && waitSeconds <= 15)) return malformed('waitSeconds must be a whole number from 0 to 15')
    const isLimit = typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= MAX_CONVERSATION_LIMIT
    return isLimit ? { ...base, op: 'conversation', limit, ...(after === undefined ? {} : { after }) } : malformed(`limit must be a whole number from 1 to ${MAX_CONVERSATION_LIMIT}`)
  }
  if (raw.op === 'ask') {
    const key = writeIdOf(raw)
    if ('status' in key) return key
    return isName(raw.from) ? { ...base, op: 'ask', from: raw.from, draft: draftOf(raw), ...key } : malformed('from must be the name of a participant')
  }
  if (raw.op === 'reply') {
    const { request, from, text } = raw
    if (typeof request !== 'string' || !isRequestId(request)) return malformed('request must be a request id')
    if (!isName(from)) return malformed('from must be the name of a participant')
    const key = writeIdOf(raw)
    if ('status' in key) return key
    return typeof text === 'string' ? { ...base, op: 'reply', request, from, text, ...key } : malformed('text must be a string')
  }
  if (raw.op === 'close') {
    const { request, from, note } = raw
    if (typeof request !== 'string' || !isRequestId(request)) return malformed('request must be a request id')
    if (!isName(from)) return malformed('from must be the name of a participant')
    if (note !== undefined && note !== null && typeof note !== 'string') return malformed('note must be a string')
    const key = writeIdOf(raw)
    if ('status' in key) return key
    return { ...base, op: 'close', request, from, ...(typeof note === 'string' ? { note } : {}), ...key }
  }
  if (raw.op === 'agentMessage') {
    // The node writes the message and its time at the top level, beside `op`.
    const { message, expiresAt } = raw
    if (!isObj(message)) return malformed('message must be an object')
    if (typeof expiresAt !== 'string' || !TIMESTAMP.test(expiresAt) || Number.isNaN(Date.parse(expiresAt))) return malformed('expiresAt must be a time such as 2026-11-24T12:00:00Z')
    return { ...base, op: 'agentMessage', message, expiresAt }
  }
  if (raw.op === 'talkReply') {
    const { inReplyTo, from, text } = raw
    if (!isMessageId(inReplyTo)) return malformed('inReplyTo must be the id of a message')
    if (!isName(from)) return malformed('from must be the name of a participant')
    const key = writeIdOf(raw)
    if ('status' in key) return key
    return typeof text === 'string' ? { ...base, op: 'talkReply', inReplyTo, from, text, ...key } : malformed('text must be a string')
  }
  if (raw.op !== 'decide') return malformed('op must be "describe", "view", "decide", "tokenUsage", "activity", "participantMetrics", "tickets", "prioritize", "moveTicket", "message", "conversation", "talkSettings", "ask", "reply", "close", "talkReply", "agentMessage", "applySettings", "createTicket", "setStatus", or "assign"')
  const decision = parseDecision(raw.decision)
  return 'status' in decision ? decision : { ...base, op: 'decide', decision }
}

export const isRuntimeError = (value: unknown): value is RuntimeError => isObj(value) && typeof value.status === 'number' && typeof value.message === 'string'
