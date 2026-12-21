import { teamNamesOf, type Config } from '../config.ts'
import { close as closeRequest, isOpen, isRequestId, isReservedName, LIMITS, parseNewRequest, reply as addReply, waitingLimitProblem } from '../requests/model.ts'
import { freshRequestId, readRequest, readRequests, REQUEST_BUSY, withRequestLock, writeRequest } from '../requests/store.ts'
import { OWNER } from '../requests/types.ts'
import { hasHiddenCharacter } from '../talk/text-rule.ts'
import { actorProblem } from './actor.ts'
import type { RuntimeDeps } from './handle.ts'
import type { AskRequest, CloseRequest, ReplyRequest, RuntimeError } from './types.ts'

/**
 * The ops `ask` and `reply`: what an agent writes through the node's MCP server. They do what `scrum request add` and `scrum request reply` do, by the same
 * rules (requests/model.ts), and add two: `from` must be a participant of this team, and a participant can reply only on a request it filed itself.
 * A refusal says the reason in one line and never holds the text.
 */

type Answer<T> = { readonly result: T } | { readonly error: RuntimeError }
const refusal = (status: number, message: string): { readonly error: RuntimeError } => ({ error: { status, message } })

/** Whether a string, or any string inside an array or object, holds a character a label may not hold. */
function holdsHidden(value: unknown): boolean {
  if (typeof value === 'string') return hasHiddenCharacter(value)
  if (typeof value === 'object' && value !== null) return Object.values(value).some(holdsHidden)
  return false
}

const isOwner = (name: string): boolean => name.normalize('NFKC').trim().toLowerCase() === OWNER

/** The addressee: the owner (in any form the command takes, which it stores as it is given), else a participant of the team. A name the team does not have is a 404, a value that is not a name is left to the request's own check. */
function addresseeProblem(config: Config, to: unknown): RuntimeError | null {
  if (typeof to !== 'string' || isOwner(to)) return null
  return teamNamesOf(config).includes(to.trim()) ? null : { status: 404, message: 'no such addressee in this team' }
}

/** `ask`: files a request for the owner, or for another participant, and answers its id: the one given (a write under a `writeId` chooses it first), else a fresh one. */
export function ask(request: AskRequest, deps: RuntimeDeps, id?: string): Answer<{ readonly id: string }> {
  const actor = actorProblem(deps.config, request.from)
  if (actor !== null) return { error: actor }
  const addressee = addresseeProblem(deps.config, request.draft.to)
  if (addressee !== null) return { error: addressee }
  // The explanation is left to its own reader (requests/explanation.ts), which holds each of its texts to the rule of its member: stricter than this one,
  // except where the protocol allows more, as a carriage return in the html of a page.
  if (holdsHidden({ ...request.draft, explanation: undefined })) return refusal(400, 'a text holds a character that is not allowed (a control or invisible character)')
  const full = waitingLimitProblem(readRequests(deps.p), request.from)
  if (full !== null) return refusal(429, full)
  const parsed = parseNewRequest(request.draft, request.from, deps.now, id ?? freshRequestId(deps.p, deps.now))
  if (!parsed.ok) return refusal(400, parsed.message)
  writeRequest(deps.p, parsed.value)
  return { result: { id: parsed.value.id } }
}

/** `reply`: adds to the thread of a request this participant filed. The turn returns to the owner, as with the command. */
export function reply(request: ReplyRequest, deps: RuntimeDeps): Answer<Record<string, never>> {
  const actor = actorProblem(deps.config, request.from)
  if (actor !== null) return { error: actor }
  if (!isRequestId(request.request)) return refusal(404, `no such request: ${request.request}`)
  const text = request.text.trim()
  const locked = withRequestLock(deps.p, request.request, (): Answer<Record<string, never>> => {
    const stored = readRequest(deps.p, request.request)
    if (stored === null) return refusal(404, `no such request: ${request.request}`)
    if (stored.from !== request.from) return refusal(403, 'a participant can reply only on a request it filed')
    if (!isOpen(stored)) return refusal(409, 'the request is closed')
    if (text === '' || text.length > LIMITS.text) return refusal(400, `text must be 1 to ${LIMITS.text} characters`)
    if (hasHiddenCharacter(text)) return refusal(400, 'the text holds a character that is not allowed (a control or invisible character)')
    writeRequest(deps.p, addReply(stored, request.from, text, deps.now))
    return { result: {} }
  })
  return locked?.value ?? refusal(503, REQUEST_BUSY)
}

/**
 * `close`: closes a request this participant filed, once the owner has answered it and the team has acted. As `scrum request close`, it takes an optional note
 * of what was done. A request that still waits for an answer is not closed (409): the agent that asked has not been answered, so closing it would drop the
 * question; and one that is closed already is a 409 too.
 */
export function close(request: CloseRequest, deps: RuntimeDeps): Answer<Record<string, never>> {
  const actor = actorProblem(deps.config, request.from)
  if (actor !== null) return { error: actor }
  if (!isRequestId(request.request)) return refusal(404, `no such request: ${request.request}`)
  const note = (request.note ?? '').trim()
  const locked = withRequestLock(deps.p, request.request, (): Answer<Record<string, never>> => {
    const stored = readRequest(deps.p, request.request)
    if (stored === null) return refusal(404, `no such request: ${request.request}`)
    if (stored.from !== request.from) return refusal(403, 'a participant can close only a request it filed')
    if (!isOpen(stored)) return refusal(409, 'the request is closed already')
    if (stored.waiting === 'owner') return refusal(409, 'the request still waits for an answer, so it cannot be closed yet')
    if (note.length > LIMITS.text) return refusal(400, `note must be at most ${LIMITS.text} characters`)
    if (hasHiddenCharacter(note)) return refusal(400, 'the note holds a character that is not allowed (a control or invisible character)')
    writeRequest(deps.p, closeRequest(stored, note, deps.now))
    return { result: {} }
  })
  return locked?.value ?? refusal(503, REQUEST_BUSY)
}
