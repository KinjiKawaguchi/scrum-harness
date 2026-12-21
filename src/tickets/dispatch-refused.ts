import { readJson, writeJson } from '../store.ts'

/** Tickets a start was refused for, and when: they are not tried again for `RETRY_MS`, so that a few that can never start do not keep the ones behind them from it. */
export type Refused = Readonly<Record<string, { readonly at: string; readonly reason: string }>>

export const RETRY_MS = 60 * 60_000

export const readRefused = (path: string): Refused => readJson<Refused>(path, {})

/** The ticket names still held back at `now`. */
export const heldBack = (refused: Refused, now: Date): ReadonlySet<string> =>
  new Set(Object.entries(refused).filter(([, one]) => now.getTime() - Date.parse(one.at) < RETRY_MS).map(([name]) => name))

/** The record with `name` added and the entries that no longer hold back anything dropped. */
export function withRefusal(refused: Refused, name: string, reason: string, now: Date): Refused {
  const kept = Object.entries(refused).filter(([, one]) => now.getTime() - Date.parse(one.at) < RETRY_MS)
  return { ...Object.fromEntries(kept), [name]: { at: now.toISOString(), reason: reason.slice(0, 200) } }
}

export const saveRefused = (path: string, refused: Refused): void => writeJson(path, refused)
