/** `readerGate`: the repositories whose pull requests may need a reader's PASS before a merge, and who the readers are. */
export type ReaderGateConfig = {
  /** Full names (`owner/name`) */
  readonly repos: readonly string[]
  /** The readers' names, as the issue body and the PASS line write them; the PASS of any one of them is enough */
  readonly readers: readonly string[]
  /** The check that must be green before the reader is waited for (`pr-result` by default) */
  readonly check: string
  /** Minutes a green pull request may wait for the PASS before the lead is told (30 by default) */
  readonly minutes: number
  /** Minutes between two reads of the code host; between them the last record is used (10 by default) */
  readonly everyMinutes: number
  /** Minutes a pull request may carry the handoff label and pass the check for a lead train before the lead is told that no train has taken it (60 by default) */
  readonly stuckMinutes: number
}

export const DEFAULT_READER_MINUTES = 30
export const DEFAULT_READ_EVERY_MINUTES = 10
export const DEFAULT_STUCK_MINUTES = 60
export const DEFAULT_READER_CHECK = 'pr-result'

const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const CHECK = /^[^\u0000-\u001f\u007f]{1,100}$/
const KEYS = ['repos', 'readers', 'check', 'minutes', 'everyMinutes', 'stuckMinutes']
const isMinutes = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1440
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The section, or null when a key is not known or a value is of the wrong shape. */
export function parseReaderGate(raw: unknown): ReaderGateConfig | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => !KEYS.includes(key))) return null
  const { repos, readers, check, minutes, everyMinutes, stuckMinutes } = raw
  if (!Array.isArray(repos) || repos.length === 0 || repos.length > 20 || !repos.every((one) => typeof one === 'string' && REPO.test(one))) return null
  if (!Array.isArray(readers) || readers.length === 0 || readers.length > 10 || !readers.every((one) => typeof one === 'string' && NAME.test(one))) return null
  if (check !== undefined && !(typeof check === 'string' && CHECK.test(check))) return null
  if ((minutes !== undefined && !isMinutes(minutes)) || (everyMinutes !== undefined && !isMinutes(everyMinutes)) || (stuckMinutes !== undefined && !isMinutes(stuckMinutes))) return null
  return {
    repos: repos as readonly string[],
    readers: readers as readonly string[],
    check: (check as string | undefined) ?? DEFAULT_READER_CHECK,
    minutes: (minutes as number | undefined) ?? DEFAULT_READER_MINUTES,
    everyMinutes: (everyMinutes as number | undefined) ?? DEFAULT_READ_EVERY_MINUTES,
    stuckMinutes: (stuckMinutes as number | undefined) ?? DEFAULT_STUCK_MINUTES,
  }
}
