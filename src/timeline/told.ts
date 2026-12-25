/**
 * What the hooks have told the node of one session's timeline: what the next change depends on, and what is sent again when the node has not kept the
 * agent yet.
 */
import type { TimelineChange } from '../agency-runtime/bindings/TimelineChange.js'

type Unstamped<T> = T extends unknown ? Omit<T, 'seq' | 'at'> : never

/** A change before it is given its `seq` and its time. */
export type Change = Unstamped<TimelineChange>

export type ToldStep = {
  readonly title?: string
  /** The line said of the step while it is being done. */
  readonly now?: string
  readonly state: 'todo' | 'doing' | 'done'
}

export type Told = {
  /** By step id, in the order the steps were first named. */
  readonly steps: Readonly<Record<string, ToldStep>>
  /** The ids of the background runs that have not ended. */
  readonly runs: readonly string[]
  readonly isWaiting: boolean
  readonly isPaused: boolean
  /** A `begin` stopped the steps under way, and they are not started again yet. */
  readonly isStopped: boolean
}

export const NOTHING_TOLD: Told = { steps: {}, runs: [], isWaiting: false, isPaused: false, isStopped: false }

export type Turned = { readonly changes: readonly Change[]; readonly told: Told }

export const unchanged = (told: Told): Turned => ({ changes: [], told })

/** The most steps a `plan` may name (Agency's docs/protocol.md, "Ids and texts"): one that names more is left out whole. */
export const MOST_PLAN_STEPS = 200

/**
 * The whole list again, for a node that lost changes. When there are more steps than a plan may hold, those left to do come first and the latest finished fill
 * what is left, since the node gives up a step still to do that a plan leaves out. Either way they stand in the order they were named.
 */
export function planOf(told: Told): Change {
  const all = Object.entries(told.steps)
  const left = all.filter(([, step]) => step.state !== 'done').slice(-MOST_PLAN_STEPS)
  const finished = all.filter(([, step]) => step.state === 'done').reverse().slice(0, MOST_PLAN_STEPS - left.length)
  const kept = new Set([...left, ...finished].map(([id]) => id))
  const steps = all
    .filter(([id]) => kept.has(id))
    .map(([id, step]) => ({ id, state: step.state, ...(step.title === undefined ? {} : { title: step.title }) }))
  return { op: 'plan', steps }
}
