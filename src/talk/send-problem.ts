/** What a send of an agent message that was not taken says of why: the node's refusal, or that it could not be reached. */
export type SendProblem = { readonly kind: 'refused' | 'unreachable'; readonly reason: string }

/**
 * A node tells a caller nothing of why it refuses before it knows who asks (an unknown team, a key that is not granted, a grant that does not take calls from this address and a bad
 * signature all read "not found"); the reason is in the node's own log. So that the one who reads the finding knows where to look, a refusal that says only that is given the way to it.
 */
const NOT_FOUND_HINT = ' (the node gives a caller no reason for this kind of refusal; its log has it: `agency logs` on the machine of the node. Usual causes: the grant of the key takes calls from other addresses only (the node grants a key once, so taking calls from more addresses needs a new key), the key is not granted at that node, the team is not in the org\'s definition)'

export const sendProblemOf = (outcome: SendProblem): string =>
  outcome.kind === 'refused' ? `the node refused it: ${outcome.reason}${/\bnot found\s*$/i.test(outcome.reason) ? NOT_FOUND_HINT : ''}` : `the node could not be reached: ${outcome.reason}`
