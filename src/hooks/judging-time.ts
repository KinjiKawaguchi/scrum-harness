/**
 * The time the guard has to judge one tool call. A hook that runs out of the time it has may let the call through, so the guard stops on its own well before that: every read of a
 * folder and every link followed checks the deadline first, and a call that is past it is refused.
 */

/** The longest a tool call is judged, in milliseconds: well inside the time the hook has (10 s). */
export const MOST_TIME = 3000

/** Until when the call at hand is judged. */
let judgedUntil = Number.POSITIVE_INFINITY

/** Thrown where the deadline has passed. The guard turns it into a refusal. */
export class OutOfTime extends Error {}

/** Starts the time of one call. */
export function startJudging(milliseconds: number = MOST_TIME): void {
  judgedUntil = performance.now() + milliseconds
}

/** Ends it: nothing is checked outside a call. */
export function stopJudging(): void {
  judgedUntil = Number.POSITIVE_INFINITY
}

/** Stops the reading where the deadline has passed. */
export function checkTime(): void {
  if (performance.now() > judgedUntil) throw new OutOfTime()
}
