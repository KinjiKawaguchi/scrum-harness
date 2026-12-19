/** `readerGate`: the repositories whose pull requests may need a reader's PASS before a merge, and who the reader is. */
export type ReaderGateConfig = {
  /** Full names (`owner/name`) */
  readonly repos: readonly string[]
  /** The reader's name, as the issue body and the PASS line write it */
  readonly reader: string
  /** The check that must be green before the reader is waited for (`pr-result` by default) */
  readonly check: string
  /** Minutes a green pull request may wait for the PASS before the lead is told (30 by default) */
  readonly minutes: number
}

export const DEFAULT_READER_MINUTES = 30
export const DEFAULT_READER_CHECK = 'pr-result'

const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const CHECK = /^[^\u0000-\u001f\u007f]{1,100}$/
const KEYS = ['repos', 'reader', 'check', 'minutes']
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The section, or null when a key is not known or a value is of the wrong shape. */
export function parseReaderGate(raw: unknown): ReaderGateConfig | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => !KEYS.includes(key))) return null
  const { repos, reader, check, minutes } = raw
  if (!Array.isArray(repos) || repos.length === 0 || repos.length > 20 || !repos.every((one) => typeof one === 'string' && REPO.test(one))) return null
  if (typeof reader !== 'string' || !NAME.test(reader)) return null
  if (check !== undefined && !(typeof check === 'string' && CHECK.test(check))) return null
  if (minutes !== undefined && !(typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440)) return null
  return { repos: repos as readonly string[], reader, check: (check as string | undefined) ?? DEFAULT_READER_CHECK, minutes: (minutes as number | undefined) ?? DEFAULT_READER_MINUTES }
}
