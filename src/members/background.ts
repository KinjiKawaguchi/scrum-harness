import { readJson } from '../store.ts'
import { baseName } from '../usage/attribution.ts'
import type { SessionSignal } from '../team/types.ts'

/**
 * A member that ended its turn to wait for a command it started (a long run in a background shell) shows `idle` in its session record, though it works: Claude
 * Code wakes it when the command ends. Its window says so ("1 shell"), and `scrum refresh` keeps what it saw there, so that the member counts as busy while the
 * command runs, and as idle again when the command outlives the bound (a forgotten command must not hide an idle member for good).
 */
export type BackgroundWork = {
  /** When the window first showed a command running, in a run of looks that all showed one (ISO 8601) */
  readonly since: string
  /** When the window last showed it */
  readonly seenAt: string
}

export type Backgrounds = Readonly<Record<string, BackgroundWork>>

/** How long a member counts as busy on the strength of a background command: the same bound as the silent window that shows one. */
export const BACKGROUND_WORK_MINUTES = 120
/** How old the last look may be: a member whose window has not been read for longer is not known to still wait. */
export const BACKGROUND_LOOK_MINUTES = 20

export const readBackgrounds = (path: string): Backgrounds => readJson<Backgrounds>(path, {})

/**
 * The record after a look at the windows. `looks` has an entry for each window that was read: true when it showed a command running. A window that was not read
 * keeps what was known (it was not seen to be done), and a window that shows none loses its entry.
 */
export function updatedBackgrounds(previous: Backgrounds, looks: Readonly<Record<string, boolean>>, now: Date): Backgrounds {
  const next: Record<string, BackgroundWork> = {}
  for (const [name, one] of Object.entries(previous)) if (!(name in looks)) next[name] = one
  for (const [name, isShown] of Object.entries(looks)) if (isShown) next[name] = { since: previous[name]?.since ?? now.toISOString(), seenAt: now.toISOString() }
  return next
}

const minutesBetween = (from: string, to: Date): number => (to.getTime() - Date.parse(from)) / 60_000

/** Whether the record says the member works on a command it started: seen lately, and not for longer than the bound. */
export function isWorkingInBackground(work: BackgroundWork | undefined, now: Date): boolean {
  return work !== undefined && minutesBetween(work.seenAt, now) <= BACKGROUND_LOOK_MINUTES && minutesBetween(work.since, now) < BACKGROUND_WORK_MINUTES
}

/** The signals with each idle member that works on a command it started shown as busy. */
export function withBackgroundWork(signals: readonly SessionSignal[], backgrounds: Backgrounds, now: Date): readonly SessionSignal[] {
  return signals.map((signal) => (signal.state === 'idle' && isWorkingInBackground(backgrounds[baseName(signal.name)], now) ? { ...signal, state: 'busy' } : signal))
}
