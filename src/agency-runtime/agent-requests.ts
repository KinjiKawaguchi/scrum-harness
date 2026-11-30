import { teamNamesOf, type Config } from '../config.ts'
import { isOpen, isReservedName, LIMITS, parseNewRequest, reply as addReply } from '../requests/model.ts'
import { freshRequestId, readRequest, writeRequest } from '../requests/store.ts'
import { OWNER } from '../requests/types.ts'
import { hasHiddenCharacter } from '../talk/text-rule.ts'
import type { RuntimeDeps } from './handle.ts'
import type { AskRequest, ReplyRequest, RuntimeError } from './types.ts'

/**
 * The ops `ask` and `reply`: what an agent writes through the node's MCP server. They do what `scrum request add` and `scrum request reply` do, by the same
 * rules (requests/model.ts), and add two: `from` must be a participant of this team, and a participant can reply only on a request it filed itself.
 * A refusal says the reason in one line and never holds the text.
 */

type Answer<T> = { readonly result: T } | { readonly error: RuntimeError }
const refusal = (status: number, message: string): { readonly error: RuntimeError } => ({ error: { status, message } })

/** The participant that acts: a name of this team's lead or members. The owner, the board and the unverified mark are names of a person or the board, never of a session. */
function actorProblem(config: Config, from: string): RuntimeError | null {
  if (isReservedName(from)) return { status: 403, message: 'from names a person or the board, not a participant of the team' }
  return teamNamesOf(config).includes(from) ? null : { status: 404, message: 'no such participant in this team' }
}

/** Whether a string, or any string inside an array or object, holds a character a label may not hold. */
function holdsHidden(value: unknown): boolean {
  if (typeof value === 'string') return hasHiddenCharacter(value)
  if (typeof value === 'object' && value !== null) return Object.values(value).some(holdsHidden)
  return false
}

const isOwner = (name: string): boolean => name.normalize('NFKC').trim().toLowerCase() === OWNER

/** The addressee as the request stores it: none for the owner, else a participant of the team. A name the team does not have is a 404, a value that is not a name is left to the request's own check. */
function addresseeProblem(config: Config, to: unknown): RuntimeError | null {
  if (typeof to !== 'string' || isOwner(to)) return null
  return teamNamesOf(config).includes(to.trim()) ? null : { status: 404, message: 'no such addressee in this team' }
}

/** A request addressed to the owner stores no addressee. */
const withoutOwner = (draft: AskRequest['draft']): Record<string, unknown> => Object.fromEntries(Object.entries(draft).filter(([field, value]) => !(field === 'to' && typeof value === 'string' && isOwner(value))))

/** `ask`: files a request for the owner, or for another participant, and answers its id. */
export function ask(request: AskRequest, deps: RuntimeDeps): Answer<{ readonly id: string }> {
  const actor = actorProblem(deps.config, request.from)
  if (actor !== null) return { error: actor }
  const addressee = addresseeProblem(deps.config, request.draft.to)
  if (addressee !== null) return { error: addressee }
  if (holdsHidden(request.draft)) return refusal(400, 'a text holds a character that is not allowed (a control or invisible character)')
  const parsed = parseNewRequest(withoutOwner(request.draft), request.from, deps.now, freshRequestId(deps.p, deps.now))
  if (!parsed.ok) return refusal(400, parsed.message)
  writeRequest(deps.p, parsed.value)
  return { result: { id: parsed.value.id } }
}

/** `reply`: adds to the thread of a request this participant filed. The turn returns to the owner, as with the command. */
export function reply(request: ReplyRequest, deps: RuntimeDeps): Answer<Record<string, never>> {
  const actor = actorProblem(deps.config, request.from)
  if (actor !== null) return { error: actor }
  const stored = readRequest(deps.p, request.request)
  if (stored === null) return refusal(404, `no such request: ${request.request}`)
  if (stored.from !== request.from) return refusal(403, 'a participant can reply only on a request it filed')
  if (!isOpen(stored)) return refusal(409, 'the request is closed')
  const text = request.text.trim()
  if (text === '' || text.length > LIMITS.text) return refusal(400, `text must be 1 to ${LIMITS.text} characters`)
  if (hasHiddenCharacter(text)) return refusal(400, 'the text holds a character that is not allowed (a control or invisible character)')
  writeRequest(deps.p, addReply(stored, request.from, text, deps.now))
  return { result: {} }
}
