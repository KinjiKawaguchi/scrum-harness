import type { Config } from '../config.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import { isLeadCaller, parseUntil } from '../members/standby.ts'
import { baseName } from '../usage/attribution.ts'
import { readJson, writeJson } from '../store.ts'

/** The lead's stop on new work for the whole team: members that finish what they may do are idle on purpose, so nothing flags them and nothing new is handed to them. */
export type Freeze = {
  readonly reason: string
  readonly since: string
  /** When it ends by itself; absent when it lasts until the lead lifts it */
  readonly until?: string
  readonly by: string
}

export type FreezeRequest = {
  readonly off: boolean
  readonly reason?: string
  readonly until?: string
  /** The session that runs the command (`SCRUM_NAME`); empty for a person at a terminal */
  readonly caller: string
  /** Where what was done is written (the events file); left out, nothing is written */
  readonly record?: (event: FreezeEvent) => void
}

/** What is written about a freeze that was set or lifted: who, and through which route (the team's lead, a person at a terminal, or an org lead listed in `freeze.leads`). */
export type FreezeEvent = { readonly type: 'freeze'; readonly action: 'set' | 'lifted'; readonly by: string; readonly route: FreezeRoute; readonly at: string }
export type FreezeRoute = 'lead' | 'terminal' | 'org-lead'

/** Whether the session is listed as an org lead of this team's machine. A session with no name never is, whatever the list holds. Pure. */
export const isOrgLead = (caller: string, config: Config): boolean => caller.trim() !== '' && (config.freeze?.leads ?? []).includes(baseName(caller).trim())

/** How the caller may freeze or unfreeze this team: as its lead, as a person at a terminal (no name), as a listed org lead, or not at all. Pure. */
export function freezeRoute(caller: string, config: Config): FreezeRoute | null {
  if (caller === '') return 'terminal'
  if (isLeadCaller(caller, config)) return 'lead'
  return isOrgLead(caller, config) ? 'org-lead' : null
}

export const readFreeze = (path: string): Freeze | null => readJson<Freeze | null>(path, null)

/** The freeze in force at `now`: one whose time has passed is not in force. Pure. */
export function activeFreeze(freeze: Freeze | null | undefined, now: Date): Freeze | null {
  if (freeze === null || freeze === undefined) return null
  return freeze.until !== undefined && Date.parse(freeze.until) <= now.getTime() ? null : freeze
}

/** One line for `scrum lint` and `scrum team`: that the team is frozen, why, by whom, since when and until when. Pure. */
export function freezeLine(freeze: Freeze): string {
  const ends = freeze.until === undefined ? `until ${SCRUM_CLI} freeze --off` : `until ${freeze.until}`
  return `Frozen: no new work (${freeze.reason}), set by ${freeze.by} since ${freeze.since}, ${ends}`
}

/** The name a freeze is set under: the session's, with `(org lead)` when it came through the org leads' route; `terminal` for a person at a terminal. */
const nameOf = (caller: string, route: FreezeRoute): string => (route === 'terminal' ? 'terminal' : route === 'org-lead' ? `${caller} (org lead)` : caller)

/** `scrum freeze --reason <text> [--until <17:30|4h|time>]`, `scrum freeze --off`, or `scrum freeze` to show it. Only the team's lead, a person at a terminal, or an org lead listed in `freeze.leads` sets or lifts it. */
export function freezeCommand(path: string, config: Config, request: FreezeRequest, now: Date): string {
  const current = activeFreeze(readFreeze(path), now)
  const isChange = request.off || request.reason !== undefined || request.until !== undefined
  if (!isChange) return current === null ? 'The team is not frozen' : freezeLine(current)
  const route = freezeRoute(request.caller, config)
  if (route === null) return `only the lead (${config.techlead}) freezes or unfreezes the team; this session is ${request.caller}`
  const by = nameOf(request.caller, route)
  if (request.off) {
    if (current === null) return 'The team is not frozen'
    writeJson(path, null)
    request.record?.({ type: 'freeze', action: 'lifted', by, route, at: now.toISOString() })
    return `Freeze ended${route === 'org-lead' ? ` by ${by}` : ''}: members are handed work again`
  }
  const reason = request.reason?.trim() ?? ''
  if (reason === '') return '--reason is needed: say why new work is stopped (it is shown in `scrum lint` and `scrum team`)'
  const until = request.until === undefined ? null : parseUntil(request.until, now, config)
  if (request.until !== undefined && (until === null || until.getTime() <= now.getTime())) return '--until must be a time in the future: 17:30, 4h, 90m, or 2026-12-01T09:00:00Z'
  const mark: Freeze = { reason, since: now.toISOString(), by, ...(until === null ? {} : { until: until.toISOString() }) }
  writeJson(path, mark)
  request.record?.({ type: 'freeze', action: 'set', by, route, at: mark.since })
  return `${freezeLine(mark)}. Idle members are not flagged (T-IDLE) and the dispatch hands out no new work; a member's own In Progress work is still nudged`
}
