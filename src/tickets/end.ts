/** What the harness reads of a ticket session's pull request, by the branch of the ticket. */
export type PullRequestState = {
  readonly state: 'open' | 'merged' | 'closed'
  readonly labels: readonly string[]
  /** The result of each check by name, at the pull request's head; a check that has not reported is absent */
  readonly checks: Readonly<Record<string, 'success' | 'failure' | 'pending'>>
}

/** What decides when a pull request is handed over to the merge daemon. */
export type HandoffRule = {
  /** The label the author puts on a pull request to hand it over */
  readonly handoffLabel: string
  /** Every check named here must have succeeded at the head; none named, and the label alone hands it over */
  readonly requiredChecks: readonly string[]
}

export type EndReason = 'merged' | 'closed' | 'ticket closed' | 'handed over'

/** Whether the pull request carries the label and every named check succeeded at its head. */
export function isHandedOver(pr: PullRequestState, rule: HandoffRule): boolean {
  return pr.state === 'open' && pr.labels.includes(rule.handoffLabel) && rule.requiredChecks.every((name) => pr.checks[name] === 'success')
}

/**
 * Why a ticket session is over, or null when it is not: its pull request was merged or closed, its ticket was closed, or its pull request was handed over
 * (labelled, with the checks done) and waits on the merge queue alone. A pull request that was never made leaves the session going.
 */
export function endReason(facts: { readonly isTicketOpen: boolean; readonly pr: PullRequestState | null }, rule: HandoffRule): EndReason | null {
  if (facts.pr?.state === 'merged') return 'merged'
  if (facts.pr?.state === 'closed') return 'closed'
  if (!facts.isTicketOpen) return 'ticket closed'
  return facts.pr !== null && isHandedOver(facts.pr, rule) ? 'handed over' : null
}
