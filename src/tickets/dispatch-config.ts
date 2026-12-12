const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The `launch.ticket.dispatch` section: the team starts sessions for the tickets that are ready, by itself, on one machine. Off when the section is absent. */
export type TicketDispatch = {
  /** The machine this team's sessions run on (the first label of its hostname): the refresh of every other machine starts nothing. The team names it, so that where work runs is set and not looked for across machines. */
  readonly machine: string
  /** The member the item is taken for when its session starts (the board item goes to In Progress, assigned to them) */
  readonly as: string
  /** No session is started while less memory than this (MiB) can be given to it */
  readonly minFreeMemoryMB: number
  /** No session is started while less disk than this (MiB) is left where the worktrees are made */
  readonly minFreeDiskMB: number
  /** No session is started while the load of the last minute per CPU is above this */
  readonly maxLoadPerCpu: number
}

export const DEFAULT_MIN_FREE_MEMORY_MB = 2048
export const DEFAULT_MIN_FREE_DISK_MB = 10_240
export const DEFAULT_MAX_LOAD_PER_CPU = 2

const KEYS = ['machine', 'as', 'minFreeMemoryMB', 'minFreeDiskMB', 'maxLoadPerCpu']
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export const DISPATCH_WORDS =
  'it takes machine (the name of the machine the sessions run on, the first label of its hostname), as (the member the board item is taken for), and optionally minFreeMemoryMB (2048 by default), minFreeDiskMB (10240 by default) and maxLoadPerCpu (2 by default)'

const isWhole = (value: unknown, least: number, most: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most

/** The section as a value of its own type, or null when a key is not known or a value is of the wrong shape. */
export function parseTicketDispatch(raw: unknown): TicketDispatch | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => !KEYS.includes(key))) return null
  const { machine, as, minFreeMemoryMB, minFreeDiskMB, maxLoadPerCpu } = raw
  if (typeof machine !== 'string' || !NAME.test(machine) || typeof as !== 'string' || !NAME.test(as)) return null
  if (minFreeMemoryMB !== undefined && !isWhole(minFreeMemoryMB, 0, 1_048_576)) return null
  if (minFreeDiskMB !== undefined && !isWhole(minFreeDiskMB, 0, 1_073_741_824)) return null
  if (maxLoadPerCpu !== undefined && !(typeof maxLoadPerCpu === 'number' && maxLoadPerCpu > 0 && maxLoadPerCpu <= 1000)) return null
  return { machine, as, minFreeMemoryMB: minFreeMemoryMB ?? DEFAULT_MIN_FREE_MEMORY_MB, minFreeDiskMB: minFreeDiskMB ?? DEFAULT_MIN_FREE_DISK_MB, maxLoadPerCpu: maxLoadPerCpu ?? DEFAULT_MAX_LOAD_PER_CPU }
}
