import { talkOf } from '../agency-runtime/config.ts'
import { keepsAgentsOut } from '../agency-runtime/work-ops.ts'
import { checkGuard } from '../board/commands.ts'
import { loadSnapshot } from '../board/snapshot.ts'
import { commandOfCall, hasUnreadCommand, isCommandTool } from '../command-tools.ts'
import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import type { Ports, ToolCall } from '../ports/index.ts'
import { logError, type Paths } from '../store.ts'
import { dueCheckpoint, loadRecords } from '../sprint/record.ts'
import { writeHeartbeat } from '../team/heartbeat.ts'
import { deliverFor } from '../talk/agent-deliver.ts'
import { noteDropSession, ownSessionNote, takeDropFrames, writeDropReply } from '../talk/drop-session.ts'
import { captureReply } from '../talk/reply.ts'
import { talkWithFor } from '../talk/target.ts'
import { baseName } from '../usage/attribution.ts'
import { openedPullRequest, recordPrAuthor } from '../team/pr-authors.ts'
import { roleOf, type Identity, type Role } from '../team/identity.ts'
import type { ActivityState } from '../team/types.ts'
import { askingSentence, chatAskReason } from './ask-owner.ts'
import { logFailure } from './fail-closed.ts'
import { keyScopeOf, noticeKeyScopeOf, projectHookFilesOf } from '../tickets/key-scope.ts'
import { readTicketSessions, type TicketSession } from '../tickets/sessions.ts'
import { pointsGateReason } from './points-gate.ts'
import { productOf } from './product.ts'
import { promptLineOf } from './prompt-line.ts'
import { isAuthRefusal, noteAuthRefusal } from '../team/auth-refusal.ts'
import { noteShellRun } from '../team/shell-wait.ts'
import { isUnreadable } from './command-reach.ts'
import { MOST_COMMAND_CHARACTERS } from './shell-words.ts'
import { inTime } from './judging-time.ts'
import { selfGuardReason, TOO_LONG } from './self-guard.ts'
import { takeNotices } from '../notices/mailbox.ts'
import { takeTaken, takenDirOf } from '../notices/task-taken.ts'
import { readReaderRecord } from '../readergate/record.ts'
import { isReader } from '../readergate/rules.ts'
import { owedReviewsText, ownItemsText } from './own-work.ts'
import { prOwnerReason } from './pr-owner-guard.ts'
import { hasStopMeasure, noteStopMeasure } from './stop-measure.ts'
import { techleadAfterTool, techleadDiff, techleadSessionStart, techleadStop } from './techlead.ts'

export type HookDeps = {
  readonly p: Paths
  readonly config: Config
  readonly now: Date
  readonly identity: Identity | null
  /** Uses the reading of operations (actions), the issues that a PR touches (code), and activity (sessions) */
  readonly ports: Pick<Ports, 'actions' | 'sessions'> & Partial<Pick<Ports, 'code' | 'board' | 'issues' | 'transcripts' | 'agentRecords' | 'writer' | 'ticketMaker'>>
  /** Starts the board re-fetch in the background */
  readonly spawnRefresh: () => void
  /** Starts the checkpoint recording in the background */
  readonly spawnCheckpoint: () => void
  /** Moves a member that its source refused to another login, in a process of its own */
  readonly spawnMoveRefused: (name: string) => void
  /** The configuration directory of the login this session runs under (`CLAUDE_CONFIG_DIR`), when it names one */
  readonly login?: string
  /** What the judgement before a call reads of the harness's state, from a caller that holds a copy of it; without one it is read from the state folder */
  readonly judged?: Judged
}

/** The harness's state as the judgement before a call reads it. */
export type Judged = {
  readonly board: () => Snapshot | null
  readonly ticketSessions: () => readonly TicketSession[]
  /** Whether the team keeps its agents from the harness's own commands and files (`keepsAgentsOut`) */
  readonly isKeptOut: () => boolean
}

const judgedOf = (deps: HookDeps): Judged =>
  deps.judged ?? {
    board: () => loadSnapshot(deps.p),
    ticketSessions: () => readTicketSessions(deps.p.ticketSessions),
    isKeptOut: () => keepsAgentsOut(deps.config, deps.ports),
  }

export type HookInput = Record<string, unknown>

/** The JSON written to stdout and the exit code. If there is no stdout, nothing is output. */
export type HookResult = { readonly stdout?: unknown; readonly exitCode: 0 }

const NOTHING: HookResult = { exitCode: 0 }

function inject(event: string, text: string): HookResult {
  if (text === '') return NOTHING
  return { exitCode: 0, stdout: { hookSpecificOutput: { hookEventName: event, additionalContext: text } } }
}

const HEARTBEAT: Readonly<Record<string, ActivityState>> = {
  SessionStart: 'idle',
  UserPromptSubmit: 'busy',
  PostToolUse: 'busy',
  Stop: 'idle',
  SessionEnd: 'ended',
}

function heartbeatState(event: string, input: HookInput): ActivityState | null {
  if (event === 'Notification') return input.notification_type === 'permission_prompt' ? 'waiting' : null
  return HEARTBEAT[event] ?? null
}

/** The tool call a hook was given, of any tool (one that runs a command line or an MCP tool). Null when the input does not name a tool. */
function toolCall(input: HookInput): ToolCall | null {
  if (typeof input.tool_name !== 'string' || input.tool_name === '') return null
  const raw = input.tool_input
  const toolInput = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return { tool: input.tool_name, input: toolInput, ...(input.tool_response === undefined ? {} : { response: input.tool_response }) }
}

function deny(reason: string): HookResult {
  return { exitCode: 0, stdout: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `scrum-harness: ${reason}` } } }
}

/**
 * While the owner's messages are on, an agent of the team is refused the commands and file writes that would make the owner's words appear in another session
 * (see self-guard.ts). A session outside the team is not touched. It is a deterrent, and the docs say so.
 */
function selfGuard(input: HookInput, deps: HookDeps): HookResult | null {
  const { identity, config } = deps
  if (identity === null) return null
  const ticketSession = config.launch?.ticket === undefined ? undefined : judgedOf(deps).ticketSessions().find((one) => one.name === identity.name)
  const isTicketSession = ticketSession !== undefined
  const isTeamAgent = roleOf(identity.name, config) !== null || isTicketSession || config.guardedNames?.includes(identity.name) === true
  // A ticket session is kept from the harness's store whether or not the owner's messages are on: the store holds the records the harness starts sessions by.
  const isStoreGuarded = ((talkOf(config) !== null || config.mergeNotice !== undefined) && isTeamAgent) || isTicketSession
  // The runtime's ops that change the team's work trust their caller as the node, so no agent of the team calls the runtime by hand while one is offered, messages or not.
  const isRuntimeGuarded = isStoreGuarded || (isTeamAgent && judgedOf(deps).isKeptOut())
  if (!isRuntimeGuarded && !isTicketSession) return null
  const keys = isTicketSession ? keyScopeOf(config) : isStoreGuarded ? noticeKeyScopeOf(config) : null
  const project = ticketSession === undefined ? undefined : { root: ticketSession.worktree, files: projectHookFilesOf(ticketSession.worktree) }
  const reason = selfGuardReason(input, deps.p, { isStoreGuarded, keys, isRuntimeGuarded, refusesUnknownTargets: (talkOf(config) !== null && isTeamAgent) || isTicketSession, ...(project === undefined ? {} : { project }) })
  return reason === null ? null : deny(`this is refused to an agent of the team: ${reason}. The owner's messages and decisions reach the team through the node; if the owner wants this done, they do it at their terminal.`)
}

/**
 * A line the reader of command words gave up on (it goes deeper than the reader reads) is refused to every session of the team, before any guard reads words: a guard
 * that sees only the part that was read would let the rest through, and so would every guard added later.
 */
function unreadableLine(input: HookInput, deps: HookDeps): HookResult | null {
  const command = commandOfCall(input)
  if (deps.identity === null || command === null) return null
  if (command.length > MOST_COMMAND_CHARACTERS) return deny(`it is a command line too long to be read in the time a hook has (over ${MOST_COMMAND_CHARACTERS} characters): put the commands in a script file, or put the text in a file with the Write tool, and run a short line that takes it from there`)
  return isUnreadable(command) ? deny('it is a command line that the guard cannot read: write the command itself in the string, or put it in a script file (a string in single quotes is read as it is written; a parameter is written as ${name}, with no space after the brace, since bash 5.3 runs what stands there; where xargs or find puts its input in place of a mark, pass it as an argument: sh -c \'echo "$1"\' _ {})') : null
}

/** The ticket session this hook runs in, by its name, when the team makes ticket sessions and the record is there. */
function ticketSessionOf(deps: HookDeps): TicketSession | undefined {
  const { identity, config } = deps
  if (identity === null || config.launch?.ticket === undefined) return undefined
  return judgedOf(deps).ticketSessions().find((one) => one.name === identity.name)
}

/** Whether the session is the lead, a member or a ticket session of the team: the sessions whose waits are watched. */
function isTeamSession(deps: HookDeps): boolean {
  const { identity, config } = deps
  if (identity === null) return false
  if (roleOf(identity.name, config) !== null) return true
  return config.launch?.ticket !== undefined && judgedOf(deps).ticketSessions().some((one) => one.name === identity.name)
}

/** Every step of the guard shares one deadline, so that a call is answered with a reason before the time of the hook is over (see judging-time.ts). */
function guard(input: HookInput, deps: HookDeps): HookResult {
  return inTime(() => guardInTime(input, deps), () => deny(TOO_LONG))
}

function guardInTime(input: HookInput, deps: HookDeps): HookResult {
  if (deps.identity !== null && hasUnreadCommand(input)) return deny('its command is not a string, so the guard cannot read it: give the command as one string')
  const unreadable = unreadableLine(input, deps)
  if (unreadable !== null) return unreadable
  const own = selfGuard(input, deps)
  if (own !== null) return own
  const ownerLine = prOwnerReason(input, deps.config, deps.identity?.name ?? null)
  if (ownerLine !== null) return deny(ownerLine)
  const call = toolCall(input)
  const snapshot = judgedOf(deps).board()
  const command = commandOfCall(input) ?? ''
  const unestimated = pointsGateReason(command, ticketSessionOf(deps), snapshot, deps.config)
  if (unestimated !== null) return deny(unestimated)
  if (call === null || snapshot === null) return NOTHING
  // The escape `SCRUM_GUARD=off` is a word in the command line of a tool that is known to run one; no other tool has it.
  const reason = checkGuard(snapshot, deps.ports.actions.actionsOf(call), deps.config, isCommandTool(input.tool_name) ? command : '')
  if (reason === null) return NOTHING
  return {
    exitCode: 0,
    stdout: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `scrum-harness: ${reason}` } },
  }
}

/** At the lead's `Stop`: the instruction to file with Agency when its last message asks the owner to decide in chat. Never fails the hook. */
function chatAskStop(input: HookInput, deps: HookDeps): string | null {
  if (!deps.config.isStopBlockEnabled || deps.identity === null) return null
  try {
    const words = lastWords(input, deps.identity.sessionId, null, deps, new Date(deps.now.getTime() - CHAT_LOOKBACK_MS))
    const sentence = words === null ? null : askingSentence(words)
    return sentence === null ? null : chatAskReason(sentence)
  } catch (error) {
    logError(deps.p, 'chat ask check', error)
    return null
  }
}

function techlead(event: string, input: HookInput, deps: HookDeps): HookResult {
  switch (event) {
    case 'SessionStart':
      return inject(event, techleadSessionStart(deps))
    case 'UserPromptSubmit':
      return inject(event, techleadDiff(deps))
    case 'PostToolUse': {
      const call = toolCall(input)
      return inject(event, call === null ? techleadDiff(deps) : techleadAfterTool(deps, call))
    }
    case 'Stop': {
      const isActive = input.stop_hook_active === true
      const reasons = [techleadStop(deps, isActive), isActive ? null : chatAskStop(input, deps)].filter((reason): reason is string => reason !== null)
      return reasons.length === 0 ? NOTHING : { exitCode: 0, stdout: { decision: 'block', reason: reasons.join('\n\n') } }
    }
    default:
      return NOTHING
  }
}

/**
 * Whether a turn ended because the subscription refused it (`StopFailure` with the error `rate_limit`: the weekly limit, or a rate limit). The session then
 * waits at its prompt for a message that cannot be answered, so the harness moves the member to a login that has room, at once.
 */
export function isUsageRefusal(input: HookInput): boolean {
  return input.hook_event_name === 'StopFailure' && input.error === 'rate_limit'
}

/** Records the member whose session opened a pull request, from the tool result. */
function notePullRequest(identity: Identity, input: HookInput, deps: HookDeps): void {
  const call = toolCall(input)
  const opened = call === null ? null : openedPullRequest(call)
  if (opened !== null) recordPrAuthor(deps.p.prAuthors, { at: deps.now.toISOString(), name: identity.name, sessionId: identity.sessionId, ...opened })
}

/** The events whose output a session reads as context: a working session takes a message at its next tool call or prompt, and a new one when it starts. */
const DELIVERS_ON = new Set(['SessionStart', 'UserPromptSubmit', 'PostToolUse'])

function contextOf(result: HookResult): string {
  const output = (result.stdout as { hookSpecificOutput?: { additionalContext?: unknown } } | undefined)?.hookSpecificOutput
  return typeof output?.additionalContext === 'string' ? output.additionalContext : ''
}

/**
 * Puts the owner's queued messages for this session's member into the context it reads, after whatever the member's own hook says (the TechLead's findings).
 * Nothing is typed into a window: a message arrives through the hook, so it can never press a key at a permission prompt. Never fails the hook.
 */
function withMessages(result: HookResult, event: string, identity: Identity, deps: HookDeps): HookResult {
  const member = baseName(identity.name)
  if (!DELIVERS_ON.has(event) || talkOf(deps.config) === null || talkWithFor(deps.config, member) === null) return result
  try {
    // A session of the team's user prints what the harness's user left for it, and takes nothing from the stores, which are closed to it (talk/drop-session.ts).
    const frames = deps.p.isDropUser ? takeDropFrames(deps.p, member, identity.sessionId, deps.now) : deliverFor(deps.p.talk, deps.config, member, deps.now, identity.sessionId, deps.ports.agentRecords ?? null)
    if (frames === null) return result
    const before = contextOf(result)
    return inject(event, before === '' ? frames : `${before}\n\n${frames}`)
  } catch (error) {
    logError(deps.p, 'talk delivery', error)
    return result
  }
}

/**
 * Puts the notices of a task that was taken (agency#5607) into the context of the session they are for: the holder, the new holder and the lead, members or ticket
 * sessions. No section of the configuration is needed. Never fails the hook.
 */
function withTaskNotices(result: HookResult, event: string, identity: Identity, deps: HookDeps): HookResult {
  if (!DELIVERS_ON.has(event)) return result
  try {
    const frame = takeTaken(takenDirOf(deps.p.dir), baseName(identity.name), deps.now)
    if (frame === null) return result
    const before = contextOf(result)
    return inject(event, before === '' ? frame : `${before}\n\n${frame}`)
  } catch (error) {
    logError(deps.p, 'task notice delivery', error)
    return result
  }
}

/**
 * Puts the notices that wait for this session's member (a pull request of its own that lost the handoff label) into the context it reads, in the fixed frame the mailbox builds.
 * It is for a member of the team only, and only when the team has a `mergeNotice` section. Never fails the hook.
 */
function withNotices(result: HookResult, event: string, identity: Identity, deps: HookDeps): HookResult {
  const member = baseName(identity.name)
  if (!DELIVERS_ON.has(event) || deps.config.mergeNotice === undefined || !deps.config.members.includes(member)) return result
  try {
    const frame = takeNotices(deps.p.notices, member, deps.now)
    if (frame === null) return result
    const before = contextOf(result)
    return inject(event, before === '' ? frame : `${before}\n\n${frame}`)
  } catch (error) {
    logError(deps.p, 'notice delivery', error)
    return result
  }
}

/**
 * When a session starts, puts what is its own into the context it reads: the items the board has assigned to a member of the team, and the pull requests that wait for the PASS of a
 * reader (`readerGate.readers`). The team's findings are the lead's and are not given here. Not for a session of a team's operating-system user, whose stores are closed to it. Never fails the hook.
 */
function withOwnWork(result: HookResult, event: string, identity: Identity, role: Role | null, deps: HookDeps): HookResult {
  if (event !== 'SessionStart' || deps.p.isDropUser) return result
  const name = baseName(identity.name)
  const parts = [
    role === 'member' ? textOrNothing('own items', deps, () => ownItemsText(loadSnapshot(deps.p), deps.config, name)) : '',
    isReader(deps.config, name) ? textOrNothing('owed reviews', deps, () => owedReviewsText(readReaderRecord(deps.p.readerGate))) : '',
  ].filter((text) => text !== '')
  if (parts.length === 0) return result
  return inject(event, [contextOf(result), ...parts].filter((text) => text !== '').join('\n\n'))
}

/** One text of the start, or nothing when making it fails (the failure is logged): a record that is broken costs its own text and none of the others. */
function textOrNothing(what: string, deps: HookDeps, make: () => string): string {
  try {
    return make()
  } catch (error) {
    logError(deps.p, what, error)
    return ''
  }
}

/** How far back the lead's last words are looked for in its transcript (its last turn is meant; this only bounds the read). */
const CHAT_LOOKBACK_MS = 30 * 60_000

/** How long a `Stop` waits for the last line of the transcript to be written, before it gives the reply up. */
const TRANSCRIPT_WAIT_MS = 2000
const TRANSCRIPT_POLL_MS = 400

function pause(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

/** The end of the session's transcript, which may not be written yet at `Stop`: read until it gives the reply or the wait is over. `readyAfterMs` is null when it did not. */
function replyFromTranscript(input: HookInput, sessionId: string, deps: HookDeps, since: Date): { readonly text: string | null; readonly readyAfterMs: number | null; readonly waitedMs: number } | null {
  const reader = deps.ports.transcripts?.lastReply
  if (reader === undefined) return null
  const path = typeof input.transcript_path === 'string' ? input.transcript_path : null
  for (let waited = 0; ; waited += TRANSCRIPT_POLL_MS) {
    const text = reader({ sessionId, path, since })
    if (text !== null) return { text, readyAfterMs: waited, waitedMs: waited }
    if (waited >= TRANSCRIPT_WAIT_MS) return { text, readyAfterMs: null, waitedMs: waited }
    pause(TRANSCRIPT_POLL_MS)
  }
}

/**
 * What the agent said last: the field the hook was given when it has one, else the end of the session's transcript. At a member's first such Stop the transcript is
 * read too when the field is there, and what was seen is kept (see stop-measure.ts), so it is known whether the field is given at all and whether the transcript is
 * written in time when it is not. `member` is the member whose reply is taken, or null when the words are read for something else.
 */
function lastWords(input: HookInput, sessionId: string, member: string | null, deps: HookDeps, since: Date): string | null {
  const given = typeof input.last_assistant_message === 'string' && input.last_assistant_message.trim() !== '' ? input.last_assistant_message : null
  // Only the Stop that takes the reply to a delivered message is measured (`member` is null for the lead's check of its chat).
  const isMeasuring = member !== null && !deps.p.isDropUser && !hasStopMeasure(deps.p.talk, member)
  if (given !== null && !isMeasuring) return given
  const read = replyFromTranscript(input, sessionId, deps, since)
  if (member !== null && isMeasuring && read !== null) {
    noteStopMeasure(deps.p.talk, { member, product: productOf(deps, member), measuredAt: deps.now.toISOString(), payloadHasLastMessage: given !== null, payloadKeys: Object.keys(input), transcriptReadyAfterMs: read.readyAfterMs, waitedMs: read.waitedMs })
  }
  return given ?? read?.text ?? null
}

/**
 * At `Stop` in a session of the team's user: what the agent said last is left for the harness's user, who takes it as the reply to the frames this session printed. Only a
 * session that has printed one leaves it. Never fails the hook.
 */
function leaveReply(input: HookInput, identity: Identity, member: string, deps: HookDeps): void {
  try {
    if (talkWithFor(deps.config, member) === null || ownSessionNote(deps.p, member, identity.sessionId)?.takenAt === undefined) return
    const text = lastWords(input, identity.sessionId, member, deps, new Date(deps.now.getTime() - CHAT_LOOKBACK_MS))
    if (text !== null) writeDropReply(deps.p, identity.sessionId, text, deps.now)
  } catch (error) {
    logError(deps.p, 'talk reply', error)
  }
}

/**
 * At `Stop`, takes the agent's reply to the owner's messages that were delivered in the turn that ended. Not when the Stop is blocked (the turn goes on, and
 * the reply is of the turn's last Stop). Never fails the hook.
 */
function withReply(result: HookResult, input: HookInput, identity: Identity, deps: HookDeps): void {
  const member = baseName(identity.name)
  if ((result.stdout as { decision?: unknown } | undefined)?.decision === 'block') return
  if (talkOf(deps.config) === null) return
  if (deps.p.isDropUser) {
    leaveReply(input, identity, member, deps)
    return
  }
  try {
    captureReply(deps.p.talk, deps.config, member, identity.sessionId, deps.now, (since) => lastWords(input, identity.sessionId, member, deps, since))
  } catch (error) {
    logError(deps.p, 'talk reply', error)
  }
}

/**
 * The hook's entry point. Does nothing in a session outside the team. Writes the heartbeat in every role, and if there is a checkpoint not yet recorded,
 * starts recording in the background (so that it is recorded if anyone on the team moves, without waiting for the TechLead's turn boundary).
 * Injects findings only to the TechLead. The write guard applies regardless of role.
 */
export function handleHook(event: string, input: HookInput, deps: HookDeps): HookResult {
  const result = handleEvent(event, input, deps)
  if (!isRefusal(result)) noteSessionSigns(event, input, deps)
  return result
}

const isRefusal = (result: HookResult): boolean => (result.stdout as { hookSpecificOutput?: { permissionDecision?: unknown } } | undefined)?.hookSpecificOutput?.permissionDecision === 'deny'

/**
 * What the hooks note of a session for the findings (a refused login, the shell call it waits for). It is done after the guard has spoken, and a failure of it (a full disk, a folder that
 * is a file) is logged and goes no further: a note that cannot be made must never take the place of a refusal, nor stop the hook. A call the guard refused is not noted, since it does not run.
 */
function noteSessionSigns(event: string, input: HookInput, deps: HookDeps): void {
  const { identity } = deps
  if (identity === null || !isTeamSession(deps)) return
  const notes = [
    () => noteAuthRefusal(deps.p.authRefusals, identity, event, input, deps.login ?? '~/.claude', deps.now),
    () => noteShellRun(deps.p.shellRuns, identity, event, input, deps.now),
  ]
  // Each note stands on its own: one that cannot be made does not keep the others from being made.
  for (const note of notes) {
    try {
      note()
    } catch (error) {
      logFailure(deps.p, 'hook note', error)
    }
  }
}

/** A member's session of the team's user tells the harness's user that it is there, so that its messages are left for it. Never fails the hook. */
function noteDropSessionOf(identity: Identity, deps: HookDeps): void {
  const member = baseName(identity.name)
  if (talkOf(deps.config) === null || talkWithFor(deps.config, member) === null) return
  try {
    noteDropSession(deps.p, member, identity.sessionId, deps.now)
  } catch (error) {
    logError(deps.p, 'talk session note', error)
  }
}

/**
 * The events of a session that reaches the harness through the drop folder alone, of a team judged from a copy: it says that it is there, is given the frames of
 * messages left for it, and at `Stop` leaves what it said last. Only what is named here is done, so that nothing of the state folder is opened.
 */
export function handleDroppedEvent(event: string, input: HookInput, deps: HookDeps): HookResult {
  const { identity } = deps
  if (identity === null || roleOf(identity.name, deps.config) === null) return NOTHING
  noteDropSessionOf(identity, deps)
  const result = withMessages(NOTHING, event, identity, deps)
  if (event === 'Stop') withReply(result, input, identity, deps)
  return result
}

/**
 * What a session's event leaves in the harness's stores: its heartbeat, the pull requests it opened, a refused login, a checkpoint that is due. A session of a
 * team's operating-system user writes none of it: the harness's stores are closed to that user, and its hook reports only through the drop folders.
 */
function noteSession(event: string, input: HookInput, identity: Identity, deps: HookDeps): void {
  if (deps.p.isDropUser) {
    noteDropSessionOf(identity, deps)
    return
  }
  const state = heartbeatState(event, input)
  if (state !== null) writeHeartbeat(deps.p, identity, state, deps.now, deps.now, false, event === 'Notification' ? (promptLineOf(input) ?? undefined) : undefined)
  if (event === 'PostToolUse') notePullRequest(identity, input, deps)
  if ((isUsageRefusal(input) || isAuthRefusal(event, input)) && deps.config.launch?.funding?.autoMove === true) deps.spawnMoveRefused(baseName(identity.name))
  if (dueCheckpoint(loadRecords(deps.p), deps.config, deps.now) !== null) deps.spawnCheckpoint()
}

function handleEvent(event: string, input: HookInput, deps: HookDeps): HookResult {
  if (event === 'PreToolUse') return guard(input, deps)
  const identity = deps.identity
  if (identity === null) return NOTHING
  const role = roleOf(identity.name, deps.config)
  // A reader that is no member of the team reads its reviews at its start, and nothing else of the team's.
  if (role === null) return withTaskNotices(withOwnWork(NOTHING, event, identity, null, deps), event, identity, deps)
  noteSession(event, input, identity, deps)
  const own = withOwnWork(role === 'techlead' ? techlead(event, input, deps) : NOTHING, event, identity, role, deps)
  const result = withTaskNotices(withNotices(withMessages(own, event, identity, deps), event, identity, deps), event, identity, deps)
  if (event === 'Stop') withReply(result, input, identity, deps)
  return result
}
