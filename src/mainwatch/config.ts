/** `alerts.mainWatch`: which repositories' main branches are watched for a red check, and when the lead and the owner are told. */
export type MainWatchConfig = {
  /** Full names (`owner/name`) */
  readonly repos: readonly string[]
  /** The checks that count; empty: every check of the newest commit counts */
  readonly requiredChecks: readonly string[]
  /** Names of steps that only fetch what a job needs (a download, a package install): a required check that fails at one of them is run again, once for each workflow run. Empty: nothing is run again. */
  readonly installSteps?: readonly string[]
  /** Minutes of a failing check on main before the lead is told */
  readonly leadMinutes: number
  /** Minutes before the owner is told, in one line with the failing job */
  readonly ownerMinutes: number
}

export const DEFAULT_LEAD_MINUTES = 30
export const DEFAULT_OWNER_MINUTES = 120

const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/
const CHECK = /^[^\u0000-\u001f\u007f]{1,100}$/
const KEYS = ['repos', 'requiredChecks', 'installSteps', 'leadMinutes', 'ownerMinutes']
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isMinutes = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 14 * 24 * 60
const isList = (value: unknown, test: (one: string) => boolean, most: number): value is readonly string[] => Array.isArray(value) && value.length <= most && value.every((one) => typeof one === 'string' && test(one))

/** The section, or null when a key is not known or a value is of the wrong shape (or the owner's time is not after the lead's). */
export function parseMainWatch(raw: unknown): MainWatchConfig | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => !KEYS.includes(key))) return null
  const { repos, requiredChecks, installSteps, leadMinutes, ownerMinutes } = raw
  if (!isList(repos, (one) => REPO.test(one), 20) || repos.length === 0) return null
  if (requiredChecks !== undefined && !isList(requiredChecks, (one) => CHECK.test(one), 50)) return null
  if (installSteps !== undefined && !isList(installSteps, (one) => CHECK.test(one), 20)) return null
  if ((leadMinutes !== undefined && !isMinutes(leadMinutes)) || (ownerMinutes !== undefined && !isMinutes(ownerMinutes))) return null
  const lead = (leadMinutes as number | undefined) ?? DEFAULT_LEAD_MINUTES
  const owner = (ownerMinutes as number | undefined) ?? DEFAULT_OWNER_MINUTES
  if (owner < lead) return null
  return { repos, requiredChecks: (requiredChecks as readonly string[] | undefined) ?? [], ...(installSteps === undefined ? {} : { installSteps: installSteps as readonly string[] }), leadMinutes: lead, ownerMinutes: owner }
}
