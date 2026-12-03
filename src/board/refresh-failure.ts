import { rmSync } from 'node:fs'
import { readJson, writeJson } from '../store.ts'
import { TeamValueError } from './team-scope.ts'

/** Why the last refresh of the board failed, kept until one works, so that the findings can say it, not only `errors.log`. */
export type RefreshFailure = {
  readonly at: string
  /** `team-value` for a team value that is not an option of the board's team field (B-TEAM-VALUE); `other` for any other failure */
  readonly kind: 'team-value' | 'other'
  /** What went wrong, cut at `MOST_CHARACTERS` */
  readonly message: string
  /** For `team-value`: the team field, the value, and the options the field has */
  readonly field?: string
  readonly value?: string
  readonly options?: readonly string[]
}

const MOST_CHARACTERS = 500

export const failureOf = (error: unknown, now: Date): RefreshFailure => {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, MOST_CHARACTERS)
  return error instanceof TeamValueError
    ? { at: now.toISOString(), kind: 'team-value', message, field: error.field, value: error.value, options: error.options }
    : { at: now.toISOString(), kind: 'other', message }
}

const isFailure = (value: unknown): value is RefreshFailure => {
  const record = value as Partial<RefreshFailure> | null
  return typeof record === 'object' && record !== null && typeof record.at === 'string' && typeof record.message === 'string' && (record.kind === 'team-value' || record.kind === 'other')
}

export const readRefreshFailure = (path: string): RefreshFailure | null => {
  const value = readJson<unknown>(path, null)
  return isFailure(value) ? value : null
}

export const writeRefreshFailure = (path: string, failure: RefreshFailure): void => writeJson(path, failure)

export const clearRefreshFailure = (path: string): void => rmSync(path, { force: true })
