import type { Config } from '../config.ts'
import { atLeast, makeFinding, type Finding } from '../findings/types.ts'
import { leadSilentOf } from './config.ts'
import { minutesSince, ownerNotice, spanText } from './text.ts'
import type { AlertEvaluation, AlertState, SilentEntry } from './types.ts'

export const LEAD_SILENT_RULE = 'M-LEAD-SILENT'
const NAMED = 5

/**
 * The findings of medium or above that stand now, each with when it was first seen, for the rule that tells the owner what the lead leaves unanswered. A finding that is gone (the lead acted,
 * or it was acknowledged) is forgotten, so one that comes again is counted from then. What reaches the owner by a path of its own (`own`: the keys of those notices) and this rule's own finding are left out.
 */
export function advanceSilent(previous: AlertState['silent'], active: readonly Finding[], own: ReadonlySet<string>, now: Date): Readonly<Record<string, SilentEntry>> {
  const counted = active.filter(atLeast('medium')).filter((finding) => finding.rule !== LEAD_SILENT_RULE && !own.has(finding.key))
  return Object.fromEntries(counted.map((finding) => [finding.key, { since: previous?.[finding.key]?.since ?? now.toISOString(), label: `${finding.rule} ${finding.subject}` }]))
}

/**
 * M-LEAD-SILENT (high): findings of medium or above have stood for `alerts.leadSilentMinutes` (60) minutes with no acknowledgement and no change, so the lead has not acted on them. The lead is told which
 * and for how long, and the owner is told once (at most once per `alerts.leadPushMinutes`) in one notice that names them. The time first seen is read from the state the watch keeps.
 */
export function evaluateLeadSilent(silent: AlertState['silent'], config: Config, now: Date, isRising = false): AlertEvaluation {
  const { minutes: limit, pushMinutes } = leadSilentOf(config)
  const waiting = Object.values(silent ?? {})
    .map((entry) => ({ ...entry, minutes: minutesSince(entry.since, now) }))
    .filter((entry) => !Number.isNaN(entry.minutes) && entry.minutes >= limit)
    .toSorted((a, b) => b.minutes - a.minutes || a.label.localeCompare(b.label))
  const oldest = waiting[0]
  if (oldest === undefined) return { findings: [], owner: [] }
  const shown = waiting.slice(0, NAMED).map((entry) => `${entry.label} (${spanText(entry.minutes)})`)
  const more = waiting.length > NAMED ? `, and ${waiting.length - NAMED} more` : ''
  const lead = config.techlead
  const message = `${waiting.length} finding${waiting.length === 1 ? '' : 's'} of medium or above ${waiting.length === 1 ? 'has' : 'have'} stood for ${limit} minutes or more with no acknowledgement and no change: ${shown.join(', ')}${more}. ${config.ownerLabel} is told`
  const finding = makeFinding({ rule: LEAD_SILENT_RULE, subject: 'lead', keySuffix: oldest.since, severity: 'high', minutes: oldest.minutes, message, fix: `Act on them, or acknowledge the ones that are meant to stand (scrum ack <rule> <subject> --for 1h --reason "<why>"); ${lead} is the one told` })
  // Where the finding rises to the lead above, the owner is told when the lead above has had its interval and the finding still stands.
  const isHeldBack = isRising && oldest.minutes < limit + pushMinutes
  return {
    findings: [finding],
    owner: isHeldBack ? [] : [
      ownerNotice({
        key: finding.key,
        head: 'Lead silent',
        push: `${lead} has left ${waiting.length} finding${waiting.length === 1 ? '' : 's'} unanswered for ${spanText(oldest.minutes)}: ${shown.join(', ')}${more}.`,
        waitingLabels: [],
        line: `the lead has left ${waiting.length} finding${waiting.length === 1 ? '' : 's'} unanswered for ${spanText(oldest.minutes)}`,
        throttle: { key: 'lead-silent', minutes: pushMinutes, renews: true },
        config,
      }),
    ],
  }
}
