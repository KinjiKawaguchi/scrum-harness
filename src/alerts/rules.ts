import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import type { DispatchRecord } from '../dispatch/types.ts'
import type { Ack } from '../findings/acks.ts'
import type { MemberState } from '../team/types.ts'
import { alertsOf } from './config.ts'
import { emptyChoices } from './empty.ts'
import { evaluateEmpty } from './empty-findings.ts'
import { epicViews } from './epic.ts'
import { evaluateEpicStalls } from './epic-findings.ts'
import { isRisingToUpperLead } from '../otherteams/rise.ts'
import type { LeadToldRecord } from '../otherteams/tell.ts'
import { evaluateOwnerUnanswered, type UnansweredMessage } from './owner-unanswered.ts'
import { evaluateLeadSilent } from './silent.ts'
import { evaluateMainRed } from '../mainwatch/evaluate.ts'
import { evaluateCapacity, type Capacity } from '../tickets/capacity.ts'
import { evaluateTicketPrompts } from '../tickets/prompt-alert.ts'
import type { TicketSession } from '../tickets/sessions.ts'
import type { MainRecord } from '../mainwatch/record.ts'
import type { ReaderRecord } from '../readergate/record.ts'
import type { AlertEvaluation, AlertState } from './types.ts'

export type AlertInput = {
  readonly snapshot: Snapshot | null
  /** Activity of the TechLead and the members */
  readonly members: readonly MemberState[]
  readonly acks: readonly Ack[]
  readonly dispatches: readonly DispatchRecord[]
  readonly alerts: AlertState
  /** What the last refresh found of the watched main branches */
  readonly mainChecks?: MainRecord | null
  /** What the last read of the reader gate found of the pull requests, for what waits behind a red main */
  readonly readerGate?: ReaderRecord | null
  /** What the last refresh of the machine that dispatches tickets found of its capacity */
  readonly ticketCapacity?: Capacity | null
  /** The sessions made for tickets, for the owner's notice of one that waits at a question */
  readonly ticketSessions?: readonly TicketSession[]
  /** The owner's messages that no agent has answered, for the owner's notice of one that waits too long */
  readonly talkUnanswered?: readonly UnansweredMessage[]
  /** What the team kept of telling the lead above of its findings, for whether what its lead leaves unanswered rises there first */
  readonly leadTold?: LeadToldRecord | null
  readonly config: Config
  readonly now: Date
}

/** What the lead leaves unanswered reaches the owner at once, unless it rises to the lead above first: then the finding stays the lead's and the lead above carries it on. */
const toTheOwnerUnless = (rises: boolean, evaluation: AlertEvaluation): AlertEvaluation => (rises ? { ...evaluation, owner: [] } : evaluation)

const NOTHING: AlertEvaluation = { findings: [], owner: [] }

/**
 * Stall detection (E-STALL: an Epic with nobody working on it, Q-EMPTY: a member with no issue to hand over). Builds the findings for the TechLead and
 * the notifications to the owner from the same material. The time first seen is read from alerts (state written by the watch process).
 */
export function evaluateAlerts(input: AlertInput): AlertEvaluation {
  const { snapshot, members, acks, dispatches, alerts, config, now } = input
  if (!alertsOf(config).enabled || snapshot === null) return NOTHING
  const stalls = evaluateEpicStalls(epicViews(snapshot, members, config), alerts.epics, config, now)
  const empties = evaluateEmpty(emptyChoices(snapshot, members, acks, dispatches, config, now), alerts.empty, config, now)
  const red = evaluateMainRed(input.mainChecks ?? null, config, now, input.readerGate)
  const capacity = evaluateCapacity(input.ticketCapacity ?? null, config, now)
  const prompts = evaluateTicketPrompts(input.ticketSessions ?? [], config, now)
  const rises = isRisingToUpperLead(config, input.leadTold)
  const silent = toTheOwnerUnless(rises, evaluateLeadSilent(alerts.silent, config, now))
  const unanswered = toTheOwnerUnless(rises, evaluateOwnerUnanswered(input.talkUnanswered ?? [], config, now))
  return { findings: [...stalls.findings, ...empties.findings, ...red.findings, ...capacity.findings, ...unanswered.findings, ...silent.findings], owner: [...stalls.owner, ...empties.owner, ...red.owner, ...capacity.owner, ...prompts.owner, ...unanswered.owner, ...silent.owner] }
}
