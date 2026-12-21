import { isConfigPath } from '../paths.ts'

const MOST_DISK_PATHS = 8
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The `launch.ticket.dispatch` section: the team starts sessions for the tickets that are ready, by itself, on one machine. Off when the section is absent. */
export type TicketDispatch = {
  /** The machine this team's sessions run on (the first label of its hostname): the refresh of every other machine starts nothing. The team names it, so that where work runs is set and not looked for across machines. */
  readonly machine: string
  /** Minutes with ready tickets, room for more sessions and no session started before the lead is told (the finding M-TICKET-STALLED) */
  readonly stallLeadMinutes: number
  /** Minutes before the owner is told too; not less than the lead's */
  readonly stallOwnerMinutes: number
  /** The member the item is taken for when its session starts (the board item goes to In Progress, assigned to them) */
  readonly as: string
  /** No session is started while less memory than this (MiB) can be given to it */
  readonly minFreeMemoryMB: number
  /** No session is started while less disk than this (MiB) is left where the worktrees are made */
  readonly minFreeDiskMB: number
  /** The folders whose disks are measured against `minFreeDiskMB`: the disk each holds, so a session's builds, which may go to another disk than the worktrees, are watched too. None: the folder of the worktrees */
  readonly diskPaths?: readonly string[]
  /** No session is started while the processes of the user the harness runs as that are running or waiting on the disk, per CPU, are more than this (the load of what other users run on a shared machine does not count) */
  readonly maxLoadPerCpu: number
}

export const DEFAULT_MIN_FREE_MEMORY_MB = 2048
export const DEFAULT_MIN_FREE_DISK_MB = 10_240
export const DEFAULT_MAX_LOAD_PER_CPU = 2
export const DEFAULT_STALL_LEAD_MINUTES = 30
export const DEFAULT_STALL_OWNER_MINUTES = 60

const KEYS = ['machine', 'as', 'minFreeMemoryMB', 'minFreeDiskMB', 'maxLoadPerCpu', 'diskPaths', 'stallLeadMinutes', 'stallOwnerMinutes']
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export const DISPATCH_WORDS =
  'it takes machine (the name of the machine the sessions run on, the first label of its hostname), as (the member the board item is taken for), and optionally minFreeMemoryMB (2048 by default), minFreeDiskMB (10240 by default), diskPaths (absolute folders whose disks are measured against minFreeDiskMB, the worktrees folder by default), maxLoadPerCpu (2 by default), stallLeadMinutes (30 by default) and stallOwnerMinutes (60 by default: how long ready tickets may wait with room for sessions before the lead, and then the owner, is told)'

const isWhole = (value: unknown, least: number, most: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most

export const isStallMinutes = (value: unknown): value is number => isWhole(value, 1, 10_080)
export const isDispatchAs = (value: unknown): value is string => typeof value === 'string' && NAME.test(value)

/** The section as a value of its own type, or null when a key is not known or a value is of the wrong shape. */
export function parseTicketDispatch(raw: unknown): TicketDispatch | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => !KEYS.includes(key))) return null
  const { machine, as, minFreeMemoryMB, minFreeDiskMB, maxLoadPerCpu, diskPaths, stallLeadMinutes, stallOwnerMinutes } = raw
  if (typeof machine !== 'string' || !NAME.test(machine) || !isDispatchAs(as)) return null
  if (minFreeMemoryMB !== undefined && !isWhole(minFreeMemoryMB, 0, 1_048_576)) return null
  if (minFreeDiskMB !== undefined && !isWhole(minFreeDiskMB, 0, 1_073_741_824)) return null
  if (maxLoadPerCpu !== undefined && !(typeof maxLoadPerCpu === 'number' && maxLoadPerCpu > 0 && maxLoadPerCpu <= 1000)) return null
  if (diskPaths !== undefined && !(Array.isArray(diskPaths) && diskPaths.length >= 1 && diskPaths.length <= MOST_DISK_PATHS && diskPaths.every(isConfigPath) && new Set(diskPaths).size === diskPaths.length)) return null
  if ((stallLeadMinutes !== undefined && !isStallMinutes(stallLeadMinutes)) || (stallOwnerMinutes !== undefined && !isStallMinutes(stallOwnerMinutes))) return null
  const lead = stallLeadMinutes ?? DEFAULT_STALL_LEAD_MINUTES
  const owner = stallOwnerMinutes ?? DEFAULT_STALL_OWNER_MINUTES
  if (owner < lead) return null
  return { machine, as, stallLeadMinutes: lead, stallOwnerMinutes: owner, minFreeMemoryMB: minFreeMemoryMB ?? DEFAULT_MIN_FREE_MEMORY_MB, minFreeDiskMB: minFreeDiskMB ?? DEFAULT_MIN_FREE_DISK_MB, maxLoadPerCpu: maxLoadPerCpu ?? DEFAULT_MAX_LOAD_PER_CPU, ...(diskPaths === undefined ? {} : { diskPaths: diskPaths as readonly string[] }) }
}
