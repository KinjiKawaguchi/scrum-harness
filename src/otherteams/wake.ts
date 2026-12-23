import type { Config } from '../config.ts'
import { alertsOf } from '../alerts/config.ts'
import { LEAD_SILENT_RULE } from '../alerts/silent.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import { lintAll, loadContext } from '../findings/lint.ts'
import { remember, unseen } from '../findings/notify.ts'
import type { Finding } from '../findings/types.ts'
import type { Ports } from '../ports/index.ts'
import { appendLine, isLockHeld, logError, readJson, writeJson, type Paths } from '../store.ts'

const NAMED = 3

/** One line for the lead's window: how many findings of other teams are new, the first few by rule and subject, and where to read them. */
export function wakeLine(fresh: readonly Finding[]): string {
  const named = fresh.slice(0, NAMED).map((finding) => `${finding.rule} ${finding.subject}`).join(', ')
  const more = fresh.length > NAMED ? ` and ${fresh.length - NAMED} more` : ''
  return `scrum-harness: ${fresh.length} new finding${fresh.length === 1 ? '' : 's'} of other teams (${named}${more}). Read them with ${SCRUM_CLI} lint`
}

/** The words for the lead that has left findings unanswered: what the finding says, and where to read them. */
export const silentLine = (finding: Finding): string => `scrum-harness: ${finding.rule}: ${finding.message}. Read them with ${SCRUM_CLI} lint`

/**
 * Wakes a lead that nothing else wakes: the lead is idle at its prompt, no watch of the team runs (a watch wakes it by its exit), and a finding that it has not been told is
 * there: one of another team (when the team reads other teams), or M-LEAD-SILENT (when the team runs alerts), which says that it has left findings unanswered. One line is typed
 * into its window, once for each finding (the same record as the watch and the hooks keep, so the finding is told by one of them and not by two). Nothing when the lead is
 * busy (its hooks tell it at the next tool call) or has no window. The line typed, or null.
 */
export function wakeIdleLead(p: Paths, config: Config, now: Date, ports: Pick<Ports, 'members' | 'sessions'>): string | null {
  const session = config.launch?.tmuxSession
  const readsOthers = config.otherTeams?.enabled === true
  if ((!readsOthers && !alertsOf(config).enabled) || session === undefined || isLockHeld(p.watchLock)) return null
  const ctx = loadContext(p, config, now, ports.sessions)
  if (ctx.members.find((member) => member.name === config.techlead)?.state !== 'idle') return null
  if (ports.members.windows(session)?.includes(config.techlead) !== true) return null
  const active = lintAll(ctx).active
  const theirs = new Set((ctx.otherTeams ?? []).map((finding) => finding.key))
  const notified = readJson<readonly string[]>(p.notified, [])
  const fresh = unseen(active, notified, 'medium').filter((finding) => theirs.has(finding.key) || finding.rule === LEAD_SILENT_RULE)
  if (fresh.length === 0) return null
  const silent = fresh.filter((finding) => finding.rule === LEAD_SILENT_RULE)
  const others = fresh.filter((finding) => finding.rule !== LEAD_SILENT_RULE)
  const line = [...(others.length === 0 ? [] : [wakeLine(others)]), ...silent.map(silentLine)].join(' ')
  try {
    ports.members.say(session, config.techlead, line)
  } catch (error) {
    logError(p, 'other-teams-wake', error)
    return null
  }
  writeJson(p.notified, remember(notified, active, fresh))
  appendLine(p.events, JSON.stringify({ at: now.toISOString(), type: 'woke-by-other-teams', keys: fresh.map((finding) => finding.key) }))
  return line
}
