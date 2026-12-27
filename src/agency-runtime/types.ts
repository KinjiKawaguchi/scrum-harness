import type { WorkStatus } from './bindings/WorkStatus.js'
/**
 * Agency's TeamView and agency-runtime/1 types. They are generated from Agency's Rust types and copied unchanged to ./bindings
 * (`scripts/agency-contract.sh update`); contract/agency.lock pins them, and `pnpm run check:agency` reports when Agency has moved on.
 */
export type { AnswerWith } from './bindings/AnswerWith.js'
export type { Blocked } from './bindings/Blocked.js'
export type { BlockedReason } from './bindings/BlockedReason.js'
export type { Date as CalendarDate } from './bindings/Date.js'
export type { Describe } from './bindings/Describe.js'
export type { EnvelopeKind } from './bindings/EnvelopeKind.js'
export type { EpicForecast } from './bindings/EpicForecast.js'
export type { PersonKind } from './bindings/PersonKind.js'
export type { PersonRole } from './bindings/PersonRole.js'
export type { PersonState } from './bindings/PersonState.js'
export type { PersonStatus } from './bindings/PersonStatus.js'
export type { Request } from './bindings/Request.js'
export type { RequestKind } from './bindings/RequestKind.js'
export type { RequestOption } from './bindings/RequestOption.js'
export type { RuntimeCall } from './bindings/RuntimeCall.js'
export type { RuntimeDecision } from './bindings/RuntimeDecision.js'
export type { RuntimeError } from './bindings/RuntimeError.js'
export type { RuntimeRequest } from './bindings/RuntimeRequest.js'
export type { RuntimeResponse } from './bindings/RuntimeResponse.js'
export type { TeamView } from './bindings/TeamView.js'
export type { ThreadMessage } from './bindings/ThreadMessage.js'
export type { Timestamp } from './bindings/Timestamp.js'
export type { WaitingOn } from './bindings/WaitingOn.js'
export type { WorkItem } from './bindings/WorkItem.js'
export type { OpenPullRequest } from './bindings/OpenPullRequest.js'
export type { Priority } from './bindings/Priority.js'
export type { PriorityChoice } from './bindings/PriorityChoice.js'
export type { Ticket } from './bindings/Ticket.js'
export type { Tickets } from './bindings/Tickets.js'
export type { WorkStatus } from './bindings/WorkStatus.js'

export const RUNTIME_VERSION = 'agency-runtime/1'

import type { ActivityEvent } from '../activity/types.ts'
import type { PriorityChoice } from './bindings/PriorityChoice.js'
import type { RuntimeRequest } from './bindings/RuntimeRequest.js'

/**
 * The optional op `tokenUsage` (agency#22). Agency has not generated bindings for it yet, so the shapes are written here from the
 * contract the node enforces. When the generated bindings gain it, replace these with the re-exports and run `scripts/agency-contract.sh update`.
 */
export const MAX_USAGE_DAYS = 90

export type TokenUsageRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'tokenUsage'; readonly days: number }

export type TokenUsage = {
  readonly org: string
  readonly team: string
  readonly days: number
  readonly generatedAt: string
  /** Oldest first, one entry per calendar day (in the runtime's time zone), today last. Cost in USD by person name. */
  readonly byDay: readonly { readonly date: string; readonly costUsd: Readonly<Record<string, number>> }[]
  readonly byPerson: readonly { readonly person: string; readonly costUsd: number; readonly tokens: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number } }[]
}

/** What the runtime accepts: the request the generated bindings define, and the optional ops written above. */
export const MAX_ACTIVITY_LIMIT = 500

/**
 * The optional op `activity` (agency#204): what the team did since a time, for the live view. Oldest first; every `at` is strictly after `since`;
 * `truncated` is true when `limit` cut the list (the client asks again from the last `at`). Written here from the contract agreed with the node
 * and web teams until the generated bindings have it.
 */
export type ActivityRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'activity'; readonly since: string; readonly limit: number }

export type Activity = {
  readonly org: string
  readonly team: string
  readonly generatedAt: string
  readonly events: readonly ActivityEvent[]
  readonly truncated: boolean
}

/**
 * The optional op `participantMetrics`: what the runtime knows of each participant's days, and whose pull requests were whose. Written here from the
 * contract the node team published (`participantmetrics.sample.json` and "Participant metrics" in the protocol) until the generated bindings have it.
 * `utcOffsetMinutes`, when the node gives it, is the time zone to cut days in; the report says which one it used.
 */
export const MIN_UTC_OFFSET_MINUTES = -720
export const MAX_UTC_OFFSET_MINUTES = 840

export type ParticipantMetricsRequest = {
  readonly runtime: string
  readonly org: string
  readonly team: string
  readonly op: 'participantMetrics'
  readonly days: number
  readonly utcOffsetMinutes?: number
}

export type ParticipantDay = {
  /** YYYY-MM-DD in the time zone that cut the days */
  readonly date: string
  /** At least one session was working */
  readonly busySeconds: number
  /** No session was working and at least one waited for a decision of a human */
  readonly waitingSeconds: number
  /** Sessions were alive and none worked or waited */
  readonly idleSeconds: number
  /** Estimated cost in USD at API prices, as in `TokenUsage` */
  readonly costUsd: number
  readonly tokens: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number }
}

export type ParticipantDays = { readonly name: string; readonly byDay: readonly ParticipantDay[] }

/** A pull request and the participant whose session made it. Only those whose author is known are listed. */
export type PullRequestAuthor = { readonly repo: string; readonly number: number; readonly by: string }

export type ParticipantMetrics = {
  readonly org: string
  readonly team: string
  readonly days: number
  readonly generatedAt: string
  readonly utcOffsetMinutes: number
  readonly participants: readonly ParticipantDays[]
  readonly pullRequests: readonly PullRequestAuthor[]
}

/** The optional op `members` (agency#2173): what the harness knows of each configured member, for the node's count of sessions per funding source. */
export type MembersRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'members' }

/** One member of the answer of `members`: only these four fields, names and times and never the content of a session. */
export type MemberFact = { readonly name: string; readonly running: boolean; readonly source: string | null; readonly standby: { readonly reason: string; readonly since: string } | null }

/** A ticket session of the team that runs on this machine: its name, its ticket (`app#42`), the member it runs as, and the funding source it runs on */
export type TicketSessionFact = { readonly name: string; readonly ticket: string; readonly member: string; readonly source: string | null }

export type TicketsRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'tickets' }

export type PrioritizeRequest = {
  readonly runtime: string
  readonly org: string
  readonly team: string
  readonly op: 'prioritize'
  readonly target: string
  readonly priority: PriorityChoice
  readonly by: string
  readonly byParticipant?: string
}

/**
 * The optional op `message` (agency#808): the owner's message to an agent, as the device signed it, with the org definition version the node holds. The
 * harness checks both itself; `by` is only a label the node adds, compared with what the harness derived. The op `conversation` reads what became of the
 * messages, and the agent's replies, after a cursor.
 */
export type MessageRequest = {
  readonly runtime: string
  readonly org: string
  readonly team: string
  readonly op: 'message'
  readonly signed: Record<string, unknown>
  readonly definition: unknown
  readonly by?: string
}

/** The call `view` with the node's current root-signed org definition, which a harness that takes messages reads to learn the highest version there is. */
export type ViewRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'view'; readonly definition?: unknown; readonly teamTurn?: boolean; readonly figures?: unknown; readonly asOf?: unknown; readonly needsMembersBelow?: unknown; readonly ticketsElsewhere?: unknown }

export const MAX_CONVERSATION_LIMIT = 500

/**
 * The optional op `talkSettings` (agency#949): what the harness runs with for the owner's messages, and where it keeps its files, for the node's `agency talk-check`.
 * Read-only, and no secret in it: the root key is a public key. `rootKey`, `owner`, `org` and `team` are what the configuration says (also when `enabled` is
 * false) and are left out when it says nothing; `custody` is the kinds of key custody a device may have to write.
 */
export type TalkSettingsRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'talkSettings' }

export type TalkSettingsPath = { readonly what: 'state' | 'talk' | 'config' | 'socket' | 'socketDir'; readonly path: string; readonly kind: 'dir' | 'file' | 'socket' }

export type TalkSettings = {
  readonly enabled: boolean
  readonly rootKey?: string
  readonly owner?: string
  readonly org?: string
  readonly team?: string
  readonly custody: readonly string[]
  readonly paths: readonly TalkSettingsPath[]
}

export type ConversationRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'conversation'; readonly after?: string; readonly limit: number }

export type ConversationEntry = {
  readonly id: string
  readonly at: string
  readonly kind: 'delivered' | 'expired' | 'refused' | 'reply' | 'held'
  readonly member: string
  readonly participant: string
  readonly message?: string
  readonly inReplyTo?: readonly string[]
  readonly text?: string
  readonly refusedBecause?: string
}

export type ConversationFeed = { readonly org: string; readonly team: string; readonly entries: readonly ConversationEntry[]; readonly cursor: string; readonly truncated: boolean }

/**
 * The optional ops `ask` and `reply` (agency#1167): what an agent writes, through the node's MCP server. `ask` files a request as `scrum request add` does and
 * answers its id; `reply` adds to the thread of a request the same participant filed, as `scrum request reply` does. `from` is the participant the node names.
 * The fields of an `ask` are checked by the same rules as the command's (src/requests/model.ts), so `draft` holds them as they came.
 */
export type AskRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'ask'; readonly from: string; readonly draft: Readonly<Record<string, unknown>>; readonly writeId?: string }

/** The idempotency key the node may send with a write (agency#1502; see write-id.ts). The generated types do not have it yet. */
export type WriteKey = { readonly writeId?: string }

export type ReplyRequest = Extract<RuntimeRequest, { readonly op: 'reply' }> & WriteKey

/**
 * The optional op `talkReply` (agency#1167), listed while messages are on: the agent's own answer to a message of the owner it was given, written through the
 * node's MCP server instead of being taken from the transcript at `Stop`. `inReplyTo` is the id of the message (the `message` of a `delivered` entry of the feed).
 */
export type TalkReplyRequest = Extract<RuntimeRequest, { readonly op: 'talkReply' }> & WriteKey

/**
 * The optional op `close` (agency#1186): an agent closes its own request once it has acted on the owner's answer, as `scrum request close` does. Only a request
 * that has been answered (the turn is the team's) can be closed. `note` is what was done, as the command's `--note`.
 */
export type CloseRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'close'; readonly request: string; readonly from: string; readonly note?: string; readonly writeId?: string }

/** The generated `ask` has the request's fields flat and typed; the harness reads them as they came and checks them with the command's rules, so its own `AskRequest` stands in for it. */
/**
 * The optional op `agentMessage` (agency#1373), listed while messages are on: a message from an agent of another team of the org, as the node read it back from
 * the sender's team's node (`message`) and the time by which the runtime must have put it into the agent's session or dropped it. The generated type has the
 * message typed; the harness reads it as it came and checks it itself (talk/agent-message.ts), so its own `AgentMessageRequest` stands in for it.
 */
export type AgentMessageRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'agentMessage'; readonly message: Readonly<Record<string, unknown>>; readonly expiresAt: string }

/**
 * The optional op `createTicket` (agency#1525): the app made a ticket. `id` is the envelope's, the one thing that makes a ticket exactly once; `target` is a
 * `createWith` the runtime gave in `tickets`; answers `{ ref }`. The generated types do not have it yet.
 */
export type CreateTicketRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'createTicket'; readonly id: string; readonly target: string; readonly title: string; readonly priority?: string; readonly by: string; readonly byParticipant?: string }

/**
 * The optional op `applySettings` (agency#4218, #4633): the settings the node worked out for the team and the signed definition they come from. The generated
 * type has them typed; the harness reads both as they came and checks them itself against the definition (settings/check.ts), so its own type stands in for it.
 */
export type ApplySettingsRequest = { readonly runtime: string; readonly org: string; readonly team: string; readonly op: 'applySettings'; readonly settings: Readonly<Record<string, unknown>>; readonly definition: unknown }

/** The board Statuses of the contract's `WorkStatus`, as `moveTicket` names them. */
export const MOVE_STATUSES = ['backlog', 'next', 'inProgress', 'release', 'done'] as const satisfies readonly WorkStatus[]

/**
 * The optional op `moveTicket` (agency#4632): an agent that `root.agentDelegations` of the signed definition gives the team's unit (by its reach) moves a ticket. `target` is a `moveWith` the runtime gave in
 * `tickets`, `status` is one of the five work statuses, `from` is the participant the node has checked; answers `{}`. It is the contract's own request.
 */
export type MoveTicketRequest = Extract<RuntimeRequest, { readonly op: 'moveTicket' }>

/**
 * The optional ops `setStatus` and `assign` (agency#5607): the team's owner changes a task's Status, or who holds it, as they saw it (`seen`). `id` is the
 * envelope's, `target` a `statusWith` or `assignWith` the runtime gave in `tickets`; answers `{}`. They are the contract's own requests.
 */
export type TaskChangeRequest = Extract<RuntimeRequest, { readonly op: 'setStatus' } | { readonly op: 'assign' }>

export type RuntimeInput = Exclude<RuntimeRequest, { readonly op: 'ask' } | { readonly op: 'agentMessage' } | { readonly op: 'applySettings' }> | ApplySettingsRequest | AgentMessageRequest | CreateTicketRequest | AskRequest | CloseRequest | TokenUsageRequest | ActivityRequest | ParticipantMetricsRequest | MembersRequest | TicketsRequest | PrioritizeRequest | MessageRequest | ConversationRequest | ViewRequest | TalkSettingsRequest
