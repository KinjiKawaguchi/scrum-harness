import type { Config } from '../config.ts'
import type { TeamContext } from '../config-operations.ts'
import { parseMainWatch, type MainWatchConfig } from '../mainwatch/config.ts'

/**
 * Stall detection (E-STALL, Q-EMPTY) and notifications to the liaison and the owner. If it is absent or enabled is not true, it does not run.
 * The harness decides what to tell, whom, and when. The liaison session only acts as the hand that sends the fixed text.
 */
export type AlertsConfig = {
  readonly enabled: boolean
  /** Name of the liaison session. The session with this name watches and receives the notification text the harness decided */
  readonly liaison?: string
  /** Minutes before an Epic with nobody working on it is raised as E-STALL */
  readonly epicStallMinutes: number
  /** Minutes before a member with no issue to hand over is also reported to the owner */
  readonly emptyEscalateMinutes: number
  /** Whether the harness shows a desktop notification (silent) directly. So that it reaches the owner even while the liaison is working */
  readonly isDesktopEnabled: boolean
  /** An Epic with a label of this name is parked on purpose, so it is not counted as E-STALL (the TechLead attaches the label) */
  readonly parkedLabels: readonly string[]
  /** Lower bound (minutes) on the interval for notifying the owner of the E-STALL of the same Epic. The TechLead and the liaison are told regardless of this interval */
  readonly epicPushMinutes: number
  /** Lower bound (minutes) on the interval for notifying the owner about the same member with no issue to hand over (Q-EMPTY-OWNER) */
  readonly emptyPushMinutes: number
  /** Minutes findings of medium or above may stand with no acknowledgement and no change before the lead has M-LEAD-SILENT and the owner is told (60 when absent) */
  readonly leadSilentMinutes?: number
  /** Lower bound (minutes) on the interval for telling the owner that the lead leaves findings unanswered (120 when absent) */
  readonly leadPushMinutes?: number
  /** Minutes an owner's message may wait with no answer before the lead has M-OWNER-UNANSWERED and the owner is told (30 when absent) */
  readonly ownerWaitMinutes?: number
  /** The main branches watched for a red check (M-MAIN-RED). None: not watched */
  readonly mainWatch?: MainWatchConfig
}

export const DEFAULT_ALERTS: AlertsConfig = {
  enabled: false,
  epicStallMinutes: 60,
  emptyEscalateMinutes: 30,
  isDesktopEnabled: true,
  parkedLabels: ['epic:parked'],
  epicPushMinutes: 24 * 60,
  emptyPushMinutes: 60,
}

export function alertsOf(config: Config): AlertsConfig {
  return config.alerts ?? DEFAULT_ALERTS
}

export const DEFAULT_LEAD_SILENT_MINUTES = 60
export const DEFAULT_LEAD_PUSH_MINUTES = 120
export const DEFAULT_OWNER_WAIT_MINUTES = 30

/** The minutes after which an owner's message with no answer is told, and the least interval between two such notices (the one of the lead's silence). */
export const ownerWaitOf = (config: Config): { readonly minutes: number; readonly pushMinutes: number } => ({
  minutes: alertsOf(config).ownerWaitMinutes ?? DEFAULT_OWNER_WAIT_MINUTES,
  pushMinutes: leadSilentOf(config).pushMinutes,
})

/** The minutes after which findings the lead leaves unanswered are told to the owner, and the least interval between two such notices. */
export const leadSilentOf = (config: Config): { readonly minutes: number; readonly pushMinutes: number } => ({
  minutes: alertsOf(config).leadSilentMinutes ?? DEFAULT_LEAD_SILENT_MINUTES,
  pushMinutes: alertsOf(config).leadPushMinutes ?? DEFAULT_LEAD_PUSH_MINUTES,
})

const isStringList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((one) => typeof one === 'string')
const isPositiveNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

/** Reads the alerts config. If the shape differs, only this feature is stopped (undefined). Missing items are filled with defaults. */
export function parseAlerts(raw: unknown): AlertsConfig | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { enabled, liaison, epicStallMinutes, emptyEscalateMinutes, isDesktopEnabled, parkedLabels, epicPushMinutes, emptyPushMinutes, leadSilentMinutes, leadPushMinutes, ownerWaitMinutes, mainWatch } = raw as Record<string, unknown>
  const isValid =
    typeof enabled === 'boolean' &&
    (liaison === undefined || (typeof liaison === 'string' && liaison !== '')) &&
    (epicStallMinutes === undefined || isPositiveNumber(epicStallMinutes)) &&
    (emptyEscalateMinutes === undefined || isPositiveNumber(emptyEscalateMinutes)) &&
    (isDesktopEnabled === undefined || typeof isDesktopEnabled === 'boolean') &&
    (parkedLabels === undefined || isStringList(parkedLabels)) &&
    (epicPushMinutes === undefined || isPositiveNumber(epicPushMinutes)) &&
    (emptyPushMinutes === undefined || isPositiveNumber(emptyPushMinutes)) &&
    (leadSilentMinutes === undefined || isPositiveNumber(leadSilentMinutes)) &&
    (leadPushMinutes === undefined || isPositiveNumber(leadPushMinutes)) &&
    (ownerWaitMinutes === undefined || isPositiveNumber(ownerWaitMinutes)) &&
    (mainWatch === undefined || parseMainWatch(mainWatch) !== null)
  if (!isValid) return undefined
  return {
    enabled,
    ...(liaison === undefined ? {} : { liaison: liaison as string }),
    epicStallMinutes: (epicStallMinutes as number | undefined) ?? DEFAULT_ALERTS.epicStallMinutes,
    emptyEscalateMinutes: (emptyEscalateMinutes as number | undefined) ?? DEFAULT_ALERTS.emptyEscalateMinutes,
    isDesktopEnabled: (isDesktopEnabled as boolean | undefined) ?? DEFAULT_ALERTS.isDesktopEnabled,
    parkedLabels: (parkedLabels as readonly string[] | undefined) ?? DEFAULT_ALERTS.parkedLabels,
    epicPushMinutes: (epicPushMinutes as number | undefined) ?? DEFAULT_ALERTS.epicPushMinutes,
    emptyPushMinutes: (emptyPushMinutes as number | undefined) ?? DEFAULT_ALERTS.emptyPushMinutes,
    ...(leadSilentMinutes === undefined ? {} : { leadSilentMinutes: leadSilentMinutes as number }),
    ...(leadPushMinutes === undefined ? {} : { leadPushMinutes: leadPushMinutes as number }),
    ...(ownerWaitMinutes === undefined ? {} : { ownerWaitMinutes: ownerWaitMinutes as number }),
    ...(mainWatch === undefined ? {} : { mainWatch: parseMainWatch(mainWatch) as MainWatchConfig }),
  }
}

const isWithinRepos = (watch: MainWatchConfig | undefined, team: TeamContext): boolean => {
  const own = new Set(team.repos.map((repo) => repo.toLowerCase()))
  return (watch?.repos ?? []).every((repo) => own.has(repo.toLowerCase()))
}

/**
 * The alerts section as the org's definition gives it, or undefined for a shape it does not have. `isDesktopEnabled` is a setting of the machine the harness runs on
 * (whether it can show a desktop notification), so the definition does not give it: a section that holds it is refused, and the value in use is the configuration file's
 * (`own`), or the default when the file has none. The repositories it watches (`mainWatch.repos`) must be among the team's own (`team.repos`, where the team's board is
 * connected): a repository outside them refuses the section, so a definition cannot make the harness read, or run again, the checks of a repository that is not the team's.
 */
export function parseAlertsFromDefinition(raw: unknown, own: unknown, team: TeamContext): AlertsConfig | undefined {
  if (typeof raw !== 'object' || raw === null || 'isDesktopEnabled' in raw) return undefined
  const parsed = parseAlerts(raw)
  if (parsed === undefined || !isWithinRepos(parsed.mainWatch, team)) return undefined
  const ownDesktop = typeof own === 'object' && own !== null ? (own as Partial<AlertsConfig>).isDesktopEnabled : undefined
  return { ...parsed, isDesktopEnabled: typeof ownDesktop === 'boolean' ? ownDesktop : DEFAULT_ALERTS.isDesktopEnabled }
}
