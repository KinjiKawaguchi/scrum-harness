import type { PersonTokens } from '../usage/summary.ts'

/**
 * What the ticket sessions of a machine that is not the node's spent, by calendar day: the sum over its sessions, so that the report names no ticket. The days are
 * cut in the time zone `offsetMinutes` says, which the node's machine compares with its own before it counts them.
 */
export type RemoteUsageDay = { readonly date: string; readonly costUsd: number; readonly tokens: PersonTokens }

export type RemoteUsage = {
  /** The time zone the days are cut in, as minutes east of UTC */
  readonly offsetMinutes: number
  /** Oldest first, only the days with some use, the last `REMOTE_USAGE_DAYS` at most */
  readonly days: readonly RemoteUsageDay[]
}

/** As many days as the node asks the team's usage for at most. */
export const REMOTE_USAGE_DAYS = 90

const DATE = /^\d{4}-\d{2}-\d{2}$/
const TOKEN_KEYS = 'cacheRead,cacheWrite,input,output'
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isCost = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e9

function parseDay(raw: unknown): RemoteUsageDay | null {
  if (!isObject(raw) || Object.keys(raw).sort().join() !== 'costUsd,date,tokens') return null
  const { date, costUsd, tokens } = raw
  if (typeof date !== 'string' || !DATE.test(date) || Number.isNaN(Date.parse(date)) || !isCost(costUsd)) return null
  if (!isObject(tokens) || Object.keys(tokens).sort().join() !== TOKEN_KEYS || !Object.values(tokens).every(isCount)) return null
  return { date, costUsd, tokens: tokens as PersonTokens }
}

/** The usage a report holds, or null when it is of the wrong shape: a day that is not one, out of order, twice, or more days than are ever asked for. */
export function parseRemoteUsage(raw: unknown): RemoteUsage | null {
  if (!isObject(raw) || Object.keys(raw).sort().join() !== 'days,offsetMinutes') return null
  const { offsetMinutes, days } = raw
  if (!(typeof offsetMinutes === 'number' && Number.isInteger(offsetMinutes) && Math.abs(offsetMinutes) <= 14 * 60)) return null
  if (!Array.isArray(days) || days.length > REMOTE_USAGE_DAYS) return null
  const parsed = days.map(parseDay)
  if (parsed.some((day) => day === null)) return null
  const sound = parsed as readonly RemoteUsageDay[]
  const isAscending = sound.every((day, i) => i === 0 || (sound[i - 1]?.date ?? '') < day.date)
  return isAscending ? { offsetMinutes, days: sound } : null
}
