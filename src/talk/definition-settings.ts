/**
 * What a definition says of a team's parties and of how its agents work: the team's owner, its participants and its practices (`units[].team`), and an agent's
 * job, brief and what it runs on (`agents[]`). Each is left out of the definition when it says none, and is null here. The reader keeps what it can read and
 * leaves the rest out, so a malformed entry never refuses a message; the checks of `applySettings` compare these with what a node hands.
 */

export type RunsOn = { readonly product: string; readonly model?: string; readonly effort?: string }

/** The parts of `units[].team` that settings are checked against. `participants` maps each participant's name to the id the org knows it by. */
export type TeamEntry = {
  readonly owner: string | null
  readonly participants: Readonly<Record<string, string>> | null
  readonly practices: string | null
  /** How the team runs, by section (`team.workingSettings`): each a JSON object shaped as the same section of the harness's configuration. Null when the definition says none */
  readonly workingSettings: Readonly<Record<string, unknown>> | null
}

export type AgentSettingsEntry = { readonly job: string | null; readonly brief: string | null; readonly runsOn: RunsOn | null }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

function participantsOf(value: unknown): Readonly<Record<string, string>> | null {
  if (!isRecord(value)) return null
  const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  return Object.fromEntries(entries)
}

/** A unit's `team`, or null for a unit that has none. */
export function teamEntryOf(unit: Record<string, unknown>): TeamEntry | null {
  if (!isRecord(unit.team)) return null
  const { owner, participants, practices, workingSettings } = unit.team
  return { owner: textOrNull(owner), participants: participantsOf(participants), practices: textOrNull(practices), workingSettings: isRecord(workingSettings) ? workingSettings : null }
}

function runsOnOf(value: unknown): RunsOn | null {
  if (!isRecord(value) || typeof value.product !== 'string') return null
  const model = textOrNull(value.model)
  const effort = textOrNull(value.effort)
  return { product: value.product, ...(model === null ? {} : { model }), ...(effort === null ? {} : { effort }) }
}

export function agentSettingsOf(entry: Record<string, unknown>): AgentSettingsEntry {
  return { job: textOrNull(entry.job), brief: textOrNull(entry.brief), runsOn: runsOnOf(entry.runsOn) }
}
