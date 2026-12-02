import { mkdirSync } from 'node:fs'
import { itemsByRef } from '../board/priority.ts'
import { label } from '../board/rules.ts'
import { parsePriority } from '../board/priority.ts'
import { withLock } from '../store.ts'
import { createTicketOf } from './config.ts'
import type { RuntimeDeps } from './handle.ts'
import { NEW_TICKET_TARGET, readTickets } from './tickets.ts'
import { madeDirOf, madeLockOf, pruneMade, readMade, writeMade } from './ticket-store.ts'
import type { CreateTicketRequest, RuntimeError } from './types.ts'

type Answer = { readonly result: { readonly ref: string } } | { readonly error: RuntimeError }
const refusal = (status: number, message: string): { readonly error: RuntimeError } => ({ error: { status, message } })

/** How long a second call for one envelope waits for the first, which is making the ticket (the node's own wait for a call is longer). */
export const MAKE_WAIT_MS = 15_000
/** An envelope is valid for 7 days (and 5 minutes); an issue made for it is no older than that. The look for the mark reads back a little further. */
const LOOK_BACK_MS = (7 * 24 * 60 + 15) * 60_000

/** The line of an issue's body that marks it as made for an envelope, whole and alone on its line. The board is the record of what was made: this is what the runtime looks for before it makes one. */
export const markOf = (id: string): string => `<!-- agency-ticket: ${id} -->`
const bodyOf = (id: string): string => `Created from the Agency app.\n\n${markOf(id)}\n`

/**
 * The op `createTicket` (agency#1525): makes one ticket for an envelope `id`, however often the node asks. The promise that holds it:
 * 1. the issue is marked with the `id`, and the runtime looks for an issue with that mark (made by its own account, in the repository, as far back as an envelope can be) before it makes
 *    one, so a runtime that lost its own files, or died between making the issue and writing it down, never makes a second;
 * 2. the calls for one `id` are serialised (a lock), so a retry that arrives while the first still works waits for it and answers what it made;
 * 3. what is left of a first call that died (the issue is made, the rest is not) is finished by the next call: every step is one that may already be done.
 * The place is checked first against what `tickets` gives (404 for any other), so nothing is made for a place the app was not given. A failure of the tracker is a
 * 503, which the node retries with the same `id`.
 */
export function createTicket(request: CreateTicketRequest, deps: RuntimeDeps): Answer {
  const { p, config, now, ports } = deps
  const setting = createTicketOf(config)
  const maker = ports.ticketMaker
  if (setting === null || maker === null) return refusal(404, 'this runtime does not make tickets')
  const priority = request.priority === undefined ? undefined : (parsePriority(request.priority) ?? undefined)
  if (request.priority !== undefined && priority === undefined) return refusal(400, 'malformed priority')
  const board = readTickets(deps, request.org, request.team)
  if ('error' in board) return board
  const parent = ((): { readonly repo: string; readonly number: number } | null | 'none' => {
    if (request.target === NEW_TICKET_TARGET) return null
    const epic = board.answer.epics.find((one) => one.createWith === request.target)
    const item = epic === undefined ? undefined : itemsByRef(board.items)(epic.ref)
    return item === undefined || item.number === null ? 'none' : { repo: item.repo, number: item.number }
  })()
  if (parent === 'none') return refusal(404, 'no such place to make a ticket')
  const dir = madeDirOf(p.dir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  pruneMade(p.dir, now)
  const locked = withLock(madeLockOf(p.dir, request.id), deps.makeWaitMs ?? MAKE_WAIT_MS, (): Answer => {
    const known = readMade(p.dir, request.id)
    if (known !== null) return { result: { ref: known.ref } }
    try {
      const mark = markOf(request.id)
      const found = maker.findMarked(setting.repo, mark, new Date(now.getTime() - LOOK_BACK_MS))
      const issue = found ?? maker.createIssue(setting.repo, request.title, bodyOf(request.id))
      maker.place(issue, { ...(priority === undefined ? {} : { priority }), ...(parent === null ? {} : { parent }) })
      const ref = label(issue)
      writeMade(p.dir, { id: request.id, ref, madeAt: now.toISOString() })
      return { result: { ref } }
    } catch (error) {
      return refusal(503, `the ticket could not be made now: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`)
    }
  })
  return locked === null ? refusal(503, 'the same ticket is being made; ask again') : locked.value
}
