/** What the harness reads of a ticket session's pull request, by the branch of the ticket. */
export type PullRequestState = {
  readonly state: 'open' | 'merged' | 'closed'
  readonly labels: readonly string[]
  /** The result of each check by name, at the pull request's head; a check that has not reported is absent */
  readonly checks: Readonly<Record<string, 'success' | 'failure' | 'pending'>>
  /** The words of the pull request; absent when they were not read */
  readonly body?: string
}

/** What decides when a pull request is handed over to the merge daemon. */
export type HandoffRule = {
  /** The label the author puts on a pull request to hand it over */
  readonly handoffLabel: string
  /** Every check named here must have succeeded at the head; none named, and the label alone hands it over */
  readonly requiredChecks: readonly string[]
}

/** The ticket a session works on: its repository's full name and its number. */
export type TicketId = { readonly repo: string; readonly number: number }

export type EndReason = 'merged' | 'closed' | 'ticket closed' | 'handed over'

/** Whether the pull request carries the label and every named check succeeded at its head. */
export function isHandedOver(pr: PullRequestState, rule: HandoffRule): boolean {
  return pr.state === 'open' && pr.labels.includes(rule.handoffLabel) && rule.requiredChecks.every((name) => pr.checks[name] === 'success')
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** `#N`, or `owner/name#N` of the ticket's own repository, as a pull request's words name a ticket. */
const referenceTo = (ticket: TicketId): string => `(?:${escaped(ticket.repo)})?#${ticket.number}\\b`

/**
 * Whether the pull request says it is only part of the ticket: its words name the ticket as `Part of #N` and no closing word (`Closes`, `Fixes`, `Resolves`)
 * names it. A pull request that names the ticket otherwise, or not at all, is the ticket's last as far as the session is concerned.
 */
export function isPartOfTicket(body: string | undefined, ticket: TicketId): boolean {
  if (body === undefined) return false
  const reference = referenceTo(ticket)
  const isClosing = new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\b:?\\s+${reference}`, 'i').test(body)
  return !isClosing && new RegExp(`\\bpart\\s+of\\s+${reference}`, 'i').test(body)
}

/**
 * Why a ticket session is over, or null when it is not: its pull request was merged or closed, its ticket was closed, or its pull request was handed over
 * (labelled, with the checks done) and waits on the merge queue alone. A pull request that was never made leaves the session going. A pull request that is
 * only part of the ticket (`isPartOfTicket`) neither ends the session when it is handed over nor when it is merged: the ticket goes on, and only its closing does.
 */
export function endReason(facts: { readonly isTicketOpen: boolean; readonly pr: PullRequestState | null; readonly ticket?: TicketId }, rule: HandoffRule): EndReason | null {
  const isPart = facts.pr !== null && facts.ticket !== undefined && isPartOfTicket(facts.pr.body, facts.ticket)
  if (facts.pr?.state === 'merged' && !isPart) return 'merged'
  if (facts.pr?.state === 'closed') return 'closed'
  if (!facts.isTicketOpen) return 'ticket closed'
  return facts.pr !== null && !isPart && isHandedOver(facts.pr, rule) ? 'handed over' : null
}
