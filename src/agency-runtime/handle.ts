import { isRefreshDue, loadSnapshot } from '../board/snapshot.ts'
import { teamNamesOf, type Config } from '../config.ts'
import { collectSignals } from '../findings/lint.ts'
import type { Ports } from '../ports/index.ts'
import { readRequests } from '../requests/store.ts'
import { logError, readJson, type Paths } from '../store.ts'
import type { ReadySince } from '../team/staffing.ts'
import { serveDropSessions } from '../talk/drop-serve.ts'
import { aggregateMembers } from '../team/state.ts'
import { runtimeOf } from './config.ts'
import { readDoneTimes } from './done-at.ts'
import { ask, close, reply } from './agent-requests.ts'
import { decide } from './decide.ts'
import { isRuntimeError, parseRuntimeRequest } from './request.ts'
import { activity } from './activity.ts'
import { participantMetrics } from './participant-metrics.ts'
import { harnessRelease } from './release.ts'
import { moveTicket } from './move-ticket.ts'
import { canCreateTicket, canMoveTicket, canPrioritize } from './work-ops.ts'
import { prioritize } from './prioritize.ts'
import { applySettings } from './apply-settings.ts'
import { conversation, message, noteDefinition } from './talk.ts'
import { noteFigures } from './figures.ts'
import { ticketScope } from '../tickets/scope.ts'
import { needsMembersOf, noteNeedsBelow } from './needs-members.ts'
import { noteTicketsElsewhere } from './tickets-elsewhere.ts'
import { agentMessage } from './agent-message.ts'
import { createTicket } from './create-ticket.ts'
import { changeTask } from './task-change.ts'
import { canChangeAssignee, canChangeStatus } from './task-state.ts'
import { talkReply } from './talk-reply.ts'
import { writeOnce } from './write-id.ts'
import { agentCheckOf, createTicketOf, talkOf } from './config.ts'
import { figuresTrust, nodeProofRefusal, offersNodeProof, type FiguresTrust } from './node-proof.ts'
import { talkSettings } from './talk-settings.ts'
import { members } from './members.ts'
import { tickets } from './tickets.ts'
import { tokenUsage } from './token-usage.ts'
import { RUNTIME_VERSION, type Describe, type RuntimeError, type RuntimeInput, type RuntimeResponse } from './types.ts'
import { teamViewProblem } from './validate.ts'
import { definitionsStamp } from '../talk/store.ts'
import { buildTeamView } from './view.ts'
import { ticketWorkerNames } from '../tickets/worker-names.ts'
import { memberWorkerOf, ticketWorkerOf } from './ticket-worker.ts'
import { DEFAULT_REMOTE_REPORT_MINUTES } from '../tickets/config.ts'
import { readRemoteReports } from '../tickets/remote-report.ts'
import { readTicketSessions } from '../tickets/sessions.ts'

export type RuntimeDeps = {
  readonly p: Paths
  readonly config: Config
  readonly now: Date
  readonly ports: Pick<Ports, 'board' | 'writer' | 'issues' | 'sessions' | 'transcripts' | 'ticketMaker' | 'members' | 'agentRecords'>
  /** Starts a board refresh in the background, so a call never waits for the board. */
  readonly spawnRefresh: () => void
  /** Starts reading the agents' transcripts in the background, for the same reason. */
  readonly spawnUsageIndex: () => void
  /** Writes the copy another account judges tool calls from; run at the end of every call */
  readonly publishView?: () => void
  /** The first label of this machine's hostname, which tells its ticket sessions from those of the machines that report to it; the hostname when not given. */
  readonly machine?: string
  /** How long a `createTicket` waits for the call for the same envelope that is still making the ticket; 15 seconds when not given. */
  readonly makeWaitMs?: number
  /** How long a write waits for the same write that is still running (`writeId`); 15 seconds when not given. */
  readonly writeWaitMs?: number
}

const OPS = ['describe', 'view', 'decide', 'tokenUsage', 'activity', 'participantMetrics', 'members', 'tickets', 'talkSettings', 'ask', 'reply', 'close']
/**
 * The ops this harness offers: `prioritize` only when the board can take a priority, `moveTicket` only when it can write Status, `message`, `conversation` and `talkReply` only when messages are on and
 * pinned, and `agentMessage` only when `runtime.talk.agentMessageCheck` is set too: without the node to check a message against, nothing tells one the node handed
 * over from a file someone wrote into the store. `createTicket` only when `runtime.createTicket` names a repository and the tracker can make a ticket.
 */
const opsOf = (deps: RuntimeDeps): string[] => [
  ...OPS,
  ...(canPrioritize(deps.ports) ? ['prioritize'] : []),
  ...(canMoveTicket(deps.ports) ? ['moveTicket'] : []),
  ...(talkOf(deps.config) === null ? [] : ['message', 'conversation', 'talkReply']),
  ...(agentCheckOf(deps.config) === null ? [] : ['agentMessage']),
  // `createTicket` only where the runtime can keep its promises: it is set to make tickets in one of the team's repositories, and the tracker can make one.
  ...(canCreateTicket(deps.config, deps.ports) ? ['createTicket'] : []),
  ...(canChangeStatus(deps) ? ['setStatus'] : []),
  ...(canChangeAssignee(deps) ? ['assign'] : []),
]
const fail = (status: number, message: string): { readonly error: RuntimeError } => ({ error: { status, message } })

function labelOf(request: RuntimeInput, config: Config): string {
  return runtimeOf(config).label ?? request.team
}

function view(request: RuntimeInput, deps: RuntimeDeps): RuntimeResponse<unknown> {
  const { p, config, now, ports } = deps
  const snapshot = loadSnapshot(p)
  if (isRefreshDue(p, config, now)) deps.spawnRefresh()
  if (snapshot === null) return fail(503, 'the board has not been read yet; a refresh was started')
  const names = teamNamesOf(config)
  const signals = collectSignals(p, config, now, ports.sessions)
  const members = aggregateMembers(signals, names)
  const ticket = config.launch?.ticket
  const sessions = readTicketSessions(p.ticketSessions)
  const remote = ticket === undefined ? undefined : { reports: readRemoteReports(p.remoteTicketSessions), now, staleMs: (ticket.remoteReportMinutes ?? DEFAULT_REMOTE_REPORT_MINUTES) * 60_000 }
  const ticketWorker = ticket === undefined ? undefined : ticketWorkerOf(ticket.agent, sessions, signals, remote)
  const workerNames = ticketWorkerNames(config)
  const workers = ticket === undefined ? [] : members.filter((member) => member.state === 'unknown' && workerNames.has(member.name)).map((member) => memberWorkerOf(member.name, sessions, signals, remote))
  const teamView = buildTeamView({ org: request.org, team: request.team, label: labelOf(request, config), config, snapshot, members, ...(ticketWorker === undefined ? {} : { ticketWorker }), workers, stored: readRequests(p), now, doneTimes: readDoneTimes(p.doneTimes), teamTurn: request.op === 'view' && request.teamTurn === true })
  const problem = teamViewProblem(teamView)
  const needs = needsMembersOf(snapshot, members, config, ticketScope(config.launch?.ticket, p.dir), readJson<ReadySince>(p.readySince, {}), now)
  const answered = needs === null ? teamView : { ...teamView, needsMembers: needs }
  const wrong = problem ?? teamViewProblem(answered)
  return wrong === null ? { result: answered } : fail(503, `the team view is not valid: ${wrong}`)
}

/** After a message was stored, what a session of the team's user is to print of it is left for that session; the answer to the node does not wait for it and does not change. */
function serving<T>(answer: RuntimeResponse<T>, deps: RuntimeDeps): RuntimeResponse<T> {
  if ('error' in answer) return answer
  try {
    serveDropSessions(deps.p, deps.config, deps.now, deps.ports.agentRecords ?? null)
  } catch (error) {
    logError(deps.p, 'talk drop', error)
  }
  return answer
}

function handle(request: RuntimeInput, deps: RuntimeDeps, trust: FiguresTrust): RuntimeResponse<unknown> {
  if (request.op === 'describe') {
    const version = harnessRelease()
    const description: Describe & { readonly features: readonly string[] } = { features: ['writeId', ...(offersNodeProof(deps.config) ? ['nodeProof'] : []), 'figures', 'needsMembers', 'needsMembersBelow', 'workingSettings', 'ticketsElsewhere'], runtimes: [RUNTIME_VERSION], ops: opsOf(deps), label: labelOf(request, deps.config), ...(version === null ? {} : { version }) }
    return { result: description }
  }
  if (request.op === 'view') {
    noteDefinition(request, deps)
    noteFigures(request, deps, trust)
    noteNeedsBelow(request, deps, trust)
    noteTicketsElsewhere(request, deps, trust)
    return view(request, deps)
  }
  if (request.op === 'tokenUsage') return tokenUsage(request, deps)
  if (request.op === 'activity') return activity(request, deps)
  if (request.op === 'participantMetrics') return participantMetrics(request, deps)
  if (request.op === 'tickets') return tickets(request, deps)
  if (request.op === 'members') return members(deps)
  if (request.op === 'talkSettings') return { result: talkSettings(deps) }
  if (request.op === 'prioritize') return prioritize(request, deps)
  if (request.op === 'moveTicket') return moveTicket(request, deps)
  if (request.op === 'message') return serving(message(request, deps), deps)
  if (request.op === 'conversation') return conversation(request, deps)
  if (request.op === 'ask') return writeOnce(request, deps, (id) => ask(request, deps, id))
  if (request.op === 'reply') return writeOnce(request, deps, () => reply(request, deps))
  if (request.op === 'close') return writeOnce(request, deps, () => close(request, deps))
  if (request.op === 'talkReply') return writeOnce(request, deps, () => talkReply(request, deps))
  if (request.op === 'agentMessage') return serving(agentMessage(request, deps), deps)
  if (request.op === 'applySettings') return applySettings(request, deps)
  if (request.op === 'createTicket') return createTicket(request, deps)
  if (request.op === 'setStatus' || request.op === 'assign') return changeTask(request, deps)
  const error = decide(deps, request.decision)
  return error === null ? { result: {} } : { error }
}

export type RuntimeOutput = { readonly stdout: string; readonly exitCode: 0 | 1 }

/**
 * The calls that change nothing the copy is made from, so that a screen that is read does not wait for a writing of the copy. A call that is not listed writes it:
 * one forgotten here is only slower. A definition that is kept on the way changes what the configuration says, whichever call keeps it.
 */
const READING_OPS: ReadonlySet<RuntimeInput['op']> = new Set(['describe', 'view', 'tokenUsage', 'activity', 'participantMetrics', 'tickets', 'members', 'talkSettings', 'conversation'])

/**
 * One call of agency-runtime/1: a JSON request in, one JSON response out. The exit code is 0 for a result and 1 for an error.
 * `deps` is null when the harness is not configured.
 */
export function runRuntime(input: string, deps: RuntimeDeps | null): RuntimeOutput {
  const request = parseRuntimeRequest(input)
  const response: RuntimeResponse<unknown> = (() => {
    if (isRuntimeError(request)) return { error: request }
    if (deps === null) return fail(503, 'scrum-harness is not configured')
    const kept = definitionsStamp(deps.p.talk)
    try {
      const refused = nodeProofRefusal(input, request.op, deps)
      return refused === null ? handle(request, deps, request.op === 'view' ? figuresTrust(input, deps) : 'refused') : { error: refused }
    } catch (error) {
      return fail(503, `the runtime cannot act now: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`)
    } finally {
      // Also after a failure: a call may have changed a part of the state before it.
      if (!READING_OPS.has(request.op) || definitionsStamp(deps.p.talk) !== kept) deps.publishView?.()
    }
  })()
  return { stdout: `${JSON.stringify(response)}\n`, exitCode: 'result' in response ? 0 : 1 }
}
