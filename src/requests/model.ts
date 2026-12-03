import { contextProblem, parseExplanation, plainTextOf } from './explanation.ts'
import type { Explanation } from '../agency-runtime/bindings/Explanation.js'
import { OWNER, UNVERIFIED, type OwnerRequest, type RequestMessage, type RequestKind, type RequestOption } from './types.ts'

const KINDS: readonly RequestKind[] = ['question', 'proposal']
const LABEL = /^[A-Za-z0-9._-]+#\d+$/
const ID = /^r-\d{8}-\d{6}-[a-z0-9]{4}$/

export const LIMITS = { title: 200, context: 4000, text: 4000, options: 8, optionKey: 20, optionText: 300, optionDetail: 2000, document: 40_000, blocks: 20, name: 80, waitingPerParticipant: 20 } as const

export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string }

const fail = (message: string): Parsed<never> => ({ ok: false, message })

const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= max

const RESERVED_NAMES = [OWNER, 'board', UNVERIFIED]

/** Names that stand for a person or for the board, not for a team session. A session cannot file or reply under one of them. */
export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.includes(name.normalize('NFKC').trim().toLowerCase())
}

/** A participant (and the member whose device signed) that a message records as its decider. */
export type Decider = { readonly participant: string; readonly by: string }

/**
 * Who decided a message, when it records a verified decision, and null otherwise. It is the participant the node named in the decision (`byParticipant`),
 * and only that: the member id in `by` is whatever account the signing device belongs to, and an account can be called `owner`, so it is never read as
 * the decider. A message must say the same participant as its author (`from`), so a record that was edited to claim the owner's name is not one.
 * A message written before the participant was recorded has only `by`; it is the owner's when the request was addressed to nobody else, or to the owner,
 * since only the owner could answer such a request, and not a decision otherwise.
 */
export function deciderOf(request: Pick<OwnerRequest, 'to'>, message: RequestMessage): Decider | null {
  if (message.by === undefined) return null
  if (message.byParticipant !== undefined) return message.from === message.byParticipant ? { participant: message.byParticipant, by: message.by } : null
  return message.from === OWNER && (request.to === undefined || request.to === OWNER) ? { participant: OWNER, by: message.by } : null
}

/** Whether the owner decided this message: a verified decision whose participant is the owner. */
export const isOwnerDecision = (request: Pick<OwnerRequest, 'to'>, message: RequestMessage): boolean => deciderOf(request, message)?.participant === OWNER

/** The author the team view reports. A message that says it is the owner's but records no decider that is the owner is not shown as the owner's. */
export function authorOf(request: Pick<OwnerRequest, 'to'>, message: RequestMessage): string {
  const decider = deciderOf(request, message)
  if (decider !== null) return decider.participant
  return message.from === OWNER ? UNVERIFIED : message.from
}

export function isRequestId(id: string): boolean {
  return ID.test(id)
}

/** Built from the time and four random characters. Only this fixed shape is used, so an id is always safe as a file name. */
export function newRequestId(now: Date, random: () => number = Math.random): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-')
  const suffix = Array.from({ length: 4 }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(random() * 36)]).join('')
  return `r-${stamp}-${suffix}`
}

function parseOptions(raw: unknown): Parsed<readonly RequestOption[]> {
  if (raw === undefined) return { ok: true, value: [] }
  if (!Array.isArray(raw) || raw.length > LIMITS.options) return fail(`options must be an array of at most ${LIMITS.options} items`)
  const options = raw.map((one): RequestOption | null => {
    const { key, text, isRecommended, detail } = (one ?? {}) as Record<string, unknown>
    if (!isText(key, LIMITS.optionKey) || !isText(text, LIMITS.optionText)) return null
    if (detail !== undefined && !(typeof detail === 'string' && detail.length <= LIMITS.optionDetail)) return null
    const hasDetail = typeof detail === 'string' && detail.trim() !== ''
    return { key: key.trim(), text: text.trim(), ...(isRecommended === true ? { isRecommended: true } : {}), ...(hasDetail ? { detail: detail.trim() } : {}) }
  })
  if (options.some((one) => one === null)) return fail(`each option needs a key (up to ${LIMITS.optionKey} characters) and a text (up to ${LIMITS.optionText})`)
  const keys = options.map((one) => one?.key)
  if (new Set(keys).size !== keys.length) return fail('option keys must be different')
  return { ok: true, value: options as readonly RequestOption[] }
}

function parseBlocks(raw: unknown): Parsed<readonly string[]> {
  if (raw === undefined) return { ok: true, value: [] }
  const isValid = Array.isArray(raw) && raw.length <= LIMITS.blocks && raw.every((one) => isText(one, LIMITS.name))
  return isValid ? { ok: true, value: (raw as readonly string[]).map((one) => one.trim()) } : fail(`blocks must be an array of at most ${LIMITS.blocks} names`)
}

/**
 * The request's `context` and its explanation, as they are kept. With an explanation, a `context` that is not empty must begin with its summary (what the
 * author writes after it is the author's), and an empty one is filled with the plain text of the explanation, so that a reader that shows only `context`
 * never reads less than one that draws the explanation.
 */
function explanationOf(record: Record<string, unknown>): Parsed<{ readonly context: string; readonly explanation?: Explanation }> {
  const written = typeof record.context === 'string' ? record.context.trim() : ''
  if (record.explanation === undefined || record.explanation === null) return { ok: true, value: { context: written } }
  const parsed = parseExplanation(record.explanation)
  if (!parsed.ok) return fail(`explanation: ${parsed.message}`)
  const problem = written === '' ? null : contextProblem(parsed.value, written)
  if (problem !== null) return fail(problem)
  return { ok: true, value: { context: written === '' ? plainTextOf(parsed.value, LIMITS.context) : written, explanation: parsed.value } }
}

/** Checks a new request from the team at the system boundary (the JSON on the command's stdin). */
export function parseNewRequest(raw: unknown, from: string, now: Date, id: string): Parsed<OwnerRequest> {
  if (typeof raw !== 'object' || raw === null) return fail('pass a JSON object')
  const record = raw as Record<string, unknown>
  if (!isText(record.title, LIMITS.title)) return fail(`title must be text of up to ${LIMITS.title} characters`)
  if (record.context !== undefined && !(typeof record.context === 'string' && record.context.length <= LIMITS.context)) return fail(`context must be at most ${LIMITS.context} characters`)
  const kind = record.kind ?? 'question'
  if (!KINDS.includes(kind as RequestKind)) return fail(`kind must be one of ${KINDS.join(' | ')}`)
  if (record.issue !== undefined && !(typeof record.issue === 'string' && LABEL.test(record.issue))) return fail('issue must look like "<repo>#<number>"')
  if (record.document !== undefined && !(typeof record.document === 'string' && record.document.length <= LIMITS.document)) return fail(`document must be Markdown of at most ${LIMITS.document} characters`)
  if (kind === 'proposal' && !(Array.isArray(record.options) && record.options.length >= 2)) return fail('a proposal needs at least two options (including declining it)')
  if (record.to !== undefined && !isText(record.to, LIMITS.name)) return fail('to must be the addressee\'s name')
  const options = parseOptions(record.options)
  if (!options.ok) return options
  const blocks = parseBlocks(record.blocks)
  if (!blocks.ok) return blocks
  const explained = explanationOf(record)
  if (!explained.ok) return explained
  return {
    ok: true,
    value: {
      id,
      title: (record.title as string).trim(),
      context: explained.value.context,
      kind: kind as RequestKind,
      from,
      createdAt: now.toISOString(),
      ...(typeof record.issue === 'string' ? { issue: record.issue } : {}),
      ...(typeof record.to === 'string' ? { to: record.to.trim() } : {}),
      ...(typeof record.document === 'string' && record.document.trim() !== '' ? { document: record.document } : {}),
      ...(explained.value.explanation === undefined ? {} : { explanation: explained.value.explanation }),
      blocks: blocks.value,
      options: options.value,
      waiting: OWNER,
      messages: [],
    },
  }
}

export type AnswerInput = { readonly text: string; readonly choice?: string }

/** Checks an answer: one of the options, or text, or both. */
export function parseAnswer(raw: unknown, request: OwnerRequest): Parsed<AnswerInput> {
  if (typeof raw !== 'object' || raw === null) return fail('pass a JSON object')
  const { text, choice } = raw as Record<string, unknown>
  const body = typeof text === 'string' ? text.trim() : ''
  if (body.length > LIMITS.text) return fail(`text must be at most ${LIMITS.text} characters`)
  if (choice !== undefined && !(typeof choice === 'string' && request.options.some((one) => one.key === choice))) return fail('choice must be the key of one of the options')
  if (body === '' && choice === undefined) return fail('give a choice or text')
  return { ok: true, value: { text: body, ...(typeof choice === 'string' ? { choice } : {}) } }
}

/**
 * A participant answered through a verified decision: `byParticipant` is the participant the node named (the owner, or the addressee of the request), and
 * `by` the member whose device signed. The message is from the participant, so it is the owner's only when the participant is the owner. The turn moves to
 * the team, and a closed request reopens so a late answer still reaches the team.
 */
export function answer(request: OwnerRequest, input: AnswerInput, now: Date, by: string, byParticipant: string): OwnerRequest {
  const { closedAt: _closedAt, closeNote: _closeNote, ...open } = request
  const message = { from: byParticipant, text: input.text, ...(input.choice === undefined ? {} : { choice: input.choice }), by, byParticipant, at: now.toISOString() }
  return { ...open, waiting: 'team', messages: [...request.messages, message] }
}

/** The team replied (a follow-up question, or the result). The turn returns to the owner. */
export function reply(request: OwnerRequest, from: string, text: string, now: Date): OwnerRequest {
  return { ...request, waiting: OWNER, messages: [...request.messages, { from, text, at: now.toISOString() }] }
}

/** The team acted on the answer. A closed request counts neither as waiting for the owner nor as the team's turn. */
export function close(request: OwnerRequest, note: string, now: Date): OwnerRequest {
  return { ...request, closedAt: now.toISOString(), ...(note === '' ? {} : { closeNote: note }) }
}

/**
 * The request is addressed to another name, and the thread says so, with who did it and why. Only the addressee changes: the turn, the options and what the owner answered stay as they were.
 * The thread is the record of where the request has been.
 */
export function readdress(request: OwnerRequest, to: string, from: string, reason: string, now: Date): OwnerRequest {
  const text = `Addressed to ${to}, which was ${request.to ?? OWNER}: ${reason}`
  return { ...request, to, messages: [...request.messages, { from, text, at: now.toISOString() }] }
}

export const isOpen = (request: OwnerRequest): boolean => request.closedAt === undefined

/** How many open requests of `from` wait for an answer (the owner's, or the addressee's). An answered or a closed request does not count. */
export const waitingFrom = (requests: readonly OwnerRequest[], from: string): number => requests.filter((request) => request.from === from && isOpen(request) && request.waiting === OWNER).length

/** Why a participant may not file another request, or null: it already has `LIMITS.waitingPerParticipant` waiting for an answer, so a loop cannot fill the owner's inbox. */
export const waitingLimitProblem = (requests: readonly OwnerRequest[], from: string): string | null =>
  waitingFrom(requests, from) >= LIMITS.waitingPerParticipant ? `${from} already has ${LIMITS.waitingPerParticipant} requests waiting for an answer; file another once one is answered or closed` : null

/** Whether this answer is the one the request already ends with, so applying it again changes nothing. */
export function isSameAnswer(request: OwnerRequest, input: AnswerInput, by: string, byParticipant: string): boolean {
  const last = request.messages.at(-1)
  return request.waiting === 'team' && isOpen(request) && last !== undefined && deciderOf(request, last)?.participant === byParticipant && last.by === by && last.text === input.text && last.choice === input.choice
}

/** The latest verified answer: the option chosen, described in the team's own words, and the text the answerer wrote. */
export function answerOf(request: OwnerRequest): { readonly chosen: string; readonly text: string } {
  const last = request.messages.findLast((message) => deciderOf(request, message) !== null)
  if (last === undefined) return { chosen: '', text: '' }
  const option = request.options.find((one) => one.key === last.choice)
  return { chosen: option === undefined ? '' : `chose "${option.key}: ${option.text}"`, text: last.text }
}
