/** Where a session's timeline changes go: the node that runs the team. */
import type { TimelineBatch } from '../agency-runtime/bindings/TimelineBatch.js'

/**
 * `taken`: the node has the batch. `refused`: it cannot read it, and never will. `later`: it takes none for now (too many calls, its view cannot be read,
 * it does not know the agent yet, or it does not answer). `unsupported`: the program has no command to send it.
 */
export type TimelineOutcome = 'taken' | 'refused' | 'later' | 'unsupported'

export type TimelineSender = (name: string, batch: TimelineBatch) => TimelineOutcome
