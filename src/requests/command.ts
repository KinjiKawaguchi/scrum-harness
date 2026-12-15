import { readFileSync, statSync } from 'node:fs'
import type { Flags } from '../cli-commands.ts'
import type { Paths } from '../store.ts'
import { quoteLine } from '../quote.ts'
import { authorOf, close, isOpen, isReservedName, isRequestId, parseNewRequest, readdress, reply, waitingLimitProblem, LIMITS } from './model.ts'
import type { AddresseeCheck } from './address.ts'
import { EXPLANATION_POINTS, NO_EXPLANATION_NOTE, PAGE_GUIDE } from './guidance.ts'
import { freshRequestId, readRequest, readRequests, withRequestLock, writeRequest } from './store.ts'
import type { OwnerRequest } from './types.ts'

export const REQUEST_USAGE = `scrum request: requests from the team to the owner
  scrum request add --from <name> [--document <Markdown file>]   Add one. The JSON on stdin: {"title","context","kind":"question|proposal","issue":"app#12","to":"<addressee's name; the owner if absent>","options":[{"key":"a","text":"...","isRecommended":true,"detail":"..."}],"blocks":["<people or issues that wait>"],"explanation":{"summary","background":{"about","whyNow","ifNobodyDecides","terms":[{"term","meaning"}]},"parts":[...],"page":{"html","fallback"}}}. A proposal needs two or more options; its body is the --document file. A name with 20 requests waiting for an answer cannot file another. With an explanation, a context begins with its summary, or is left out and filled from it. A request's main body is a page by default, unless it is a plain question that a line of text answers. A page (explanation.page) is a whole HTML page that runs its own scripts and can hold interactive views (tabs, toggles, sliders, a working mock of a screen), charts drawn from data written into it, and libraries from a short list, of at most 200,000 characters with a fallback in words of at most 2,000: see ${PAGE_GUIDE}, which says what a page can do and the rules it keeps, in Agency's repository, or the tool page_guide of \`agency mcp\`.
  Writing it, with or without an explanation (the same words as the ask_owner tool of the node): ${EXPLANATION_POINTS}
  scrum request list [--all]          Open requests (--all adds closed ones)
  scrum request show <id>             One request with its thread
  scrum request reply <id> --from <name> --text "<text>"   Reply for the team (the turn returns to the owner)
  scrum request close <id> [--note "<what was done>"]      Close it once the team has acted on the answer (R-ANSWERED goes away)
  scrum request address <id> --to <name> --from <name> --reason "<why>"   Address an open request to another member of the team (an agent of its unit, once the org definition is read), for a request whose addressee is gone (R-AGENT-REMOVED); the thread keeps who did it and why`

function line(request: OwnerRequest): string {
  const turn = !isOpen(request) ? 'closed' : request.waiting === 'owner' ? 'waiting for the owner' : "the team's turn"
  const issue = request.issue === undefined ? '' : ` ${request.issue}`
  const to = request.to === undefined ? '' : ` -> ${request.to}`
  return `${request.id} [${turn}] (${request.kind}) ${request.title}${issue} - ${request.from}${to}`
}

function show(request: OwnerRequest): string {
  const options = request.options.map((one) => `  ${one.key}: ${one.text}${one.isRecommended === true ? ' (recommended)' : ''}`)
  const messages = request.messages.map((one) => `  [${one.at}] ${authorOf(request, one)}${one.by === undefined ? '' : ` (signed by the device of member ${one.by})`}${one.choice === undefined ? '' : ` (chose: ${one.choice})`}: ${quoteLine(one.text, LIMITS.text)}`)
  const parts = [line(request), request.context, ...(options.length > 0 ? ['Options:', ...options] : []), ...(messages.length > 0 ? ['Thread:', ...messages] : []), request.closeNote === undefined ? '' : `Closing note: ${request.closeNote}`]
  return parts.filter((part) => part !== '').join('\n')
}

const RESERVED_MESSAGE = '--from names the team session that acts; owner, board, and unverified are not session names, and the owner speaks only through a decision'

/** The session name from --from, or null when it is missing or too long, or 'reserved' when it is a name that stands for a person or the board. */
function nameFlag(flags: Flags): string | 'reserved' | null {
  const from = flags.from
  if (typeof from !== 'string' || from.trim() === '' || from.length > LIMITS.name) return null
  return isReservedName(from) ? 'reserved' : from.trim()
}

/** Reads the proposal's body from a file. A file that is too large or cannot be read is refused. */
function readDocument(path: string): string | { readonly error: string } {
  try {
    if (statSync(path).size > LIMITS.document * 4) return { error: `the --document file is too large (at most ${LIMITS.document} characters)` }
    return readFileSync(path, 'utf8')
  } catch {
    return { error: `cannot read the --document file: ${path}` }
  }
}

function addRequest(p: Paths, flags: Flags, stdin: string, now: Date): string {
  const from = nameFlag(flags)
  if (from === null) return 'pass --from <name>, the name of the session that files it'
  if (from === 'reserved') return RESERVED_MESSAGE
  let raw: unknown
  try {
    raw = JSON.parse(stdin)
  } catch {
    return 'pass JSON on stdin (run `scrum request` for the shape)'
  }
  const full = waitingLimitProblem(readRequests(p), from)
  if (full !== null) return `could not add: ${full}`
  const document = typeof flags.document === 'string' ? readDocument(flags.document) : null
  if (typeof document === 'object' && document !== null) return document.error
  const input = typeof document === 'string' && typeof raw === 'object' && raw !== null ? { ...(raw as Record<string, unknown>), document } : raw
  const parsed = parseNewRequest(input, from, now, freshRequestId(p, now))
  if (!parsed.ok) return `could not add: ${parsed.message}`
  writeRequest(p, parsed.value)
  return `added: ${parsed.value.id}`
}

const BUSY_MESSAGE = 'could not write: another change to this request is in progress; run the command again'

/** Reads, changes and writes one stored request under its lock, so that a change made at the same moment elsewhere (the owner's answer, say) is not taken away. */
function updateRequest(p: Paths, id: string | undefined, run: (request: OwnerRequest) => OwnerRequest | string): string {
  if (id === undefined || !isRequestId(id)) return `no such request: ${id ?? '(no id)'}`
  const locked = withRequestLock(p, id, () => {
    const request = readRequest(p, id)
    if (request === null) return `no such request: ${id}`
    const result = run(request)
    if (typeof result === 'string') return result
    writeRequest(p, result)
    return line(result)
  })
  return locked === null ? BUSY_MESSAGE : locked.value
}

/** `scrum request address`: the checks, and then the request addressed to the other name. A closed request, no reason, the owner and the names that stand for a person are refused. */
function addressRequest(request: OwnerRequest, flags: Flags, now: Date, addressees: AddresseeCheck): OwnerRequest | string {
  if (!isOpen(request)) return `already closed: ${line(request)}`
  const from = nameFlag(flags)
  const to = typeof flags.to === 'string' ? flags.to.trim() : ''
  const reason = typeof flags.reason === 'string' ? flags.reason.trim() : ''
  if (from === 'reserved') return RESERVED_MESSAGE
  if (from === null || to === '' || reason === '' || reason.length > LIMITS.text) return `pass --to <name>, --from <name> and --reason "<why, up to ${LIMITS.text} characters>"`
  if (isReservedName(to)) return `${to} is not a member of the team: a request for the owner is filed with \`scrum request add\`, not addressed to the owner`
  if (to === request.to) return `already addressed to ${to}`
  const problem = addressees(to)
  return problem === null ? readdress(request, to, from, reason, now) : `not addressed: ${problem}`
}

export function requestCommand(p: Paths, positional: readonly string[], flags: Flags, stdin: string, now: Date, addressees: AddresseeCheck = () => null): string {
  const [sub, id] = positional
  switch (sub) {
    case 'add':
      return addRequest(p, flags, stdin, now)
    case 'list': {
      const shown = readRequests(p).filter((one) => flags.all === true || isOpen(one))
      return shown.length === 0 ? 'no open requests' : shown.map(line).join('\n')
    }
    case 'show': {
      const request = id === undefined ? null : readRequest(p, id)
      return request === null ? `no such request: ${id ?? '(no id)'}` : show(request)
    }
    case 'reply':
      return updateRequest(p, id, (request) => {
        const from = nameFlag(flags)
        const text = typeof flags.text === 'string' ? flags.text.trim() : ''
        if (from === 'reserved') return RESERVED_MESSAGE
        if (from === null || text === '' || text.length > LIMITS.text) return `pass --from <name> and --text "<text of up to ${LIMITS.text} characters>"`
        return reply(request, from, text, now)
      })
    case 'close':
      return updateRequest(p, id, (request) => {
        if (!isOpen(request)) return `already closed: ${line(request)}`
        const note = typeof flags.note === 'string' ? flags.note.trim().slice(0, LIMITS.text) : ''
        return close(request, note, now)
      })
    case 'address':
      return updateRequest(p, id, (request) => addressRequest(request, flags, now, addressees))
    default:
      return REQUEST_USAGE
  }
}

/**
 * `scrum request` as a person or an agent runs it: the command, and after a request was filed without an explanation, one more line that tells how to write one.
 * The request is filed as it is. The line is not part of `requestCommand`'s answer, which other code reads the id from.
 */
export function requestCli(p: Paths, positional: readonly string[], flags: Flags, stdin: string, now: Date, addressees?: AddresseeCheck): string {
  const answer = requestCommand(p, positional, flags, stdin, now, addressees)
  if (positional[0] !== 'add' || !answer.startsWith('added: ')) return answer
  return readRequest(p, answer.slice('added: '.length))?.explanation === undefined ? `${answer}\n${NO_EXPLANATION_NOTE}` : answer
}
