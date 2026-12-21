import type { Config } from '../config.ts'
import { fingerprintOf, showsChoice } from '../members/stuck-screen.ts'
import type { Ports } from '../ports/index.ts'
import { tellLead } from './lead-notice.ts'
import { livenessOf } from './liveness-config.ts'
import { labelOf } from './ref.ts'
import { readTicketSessions, saveTicketSessions, withSession, type SessionWait, type TicketSession } from './sessions.ts'

const minutesSince = (from: string, now: Date): number => Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000))

const keep = (path: string, session: TicketSession, wait: SessionWait | undefined): void => {
  const { waiting: _before, ...rest } = session
  saveTicketSessions(path, withSession(readTicketSessions(path), wait === undefined ? rest : { ...rest, waiting: wait }))
}

/**
 * A running session's window that shows a question and does not change. Looked at at each refresh: once the same question has stood for
 * `launch.ticket.liveness.promptMinutes` (10), the keys set for it are pressed once; a question with no answer set, or one still there after its answer, is
 * reported (the finding M-TICKET-PROMPT stands while it is), and the lead the team names is told (see lead-notice.ts). A question that is not one of the set ones is never answered by guess. The lines to tell, or null.
 */
export function watchPrompt(config: Config, ports: Ports, session: TicketSession, path: string, now: Date, machine: string): string | null {
  const launch = config.launch
  if (launch === undefined) return null
  const { promptMinutes, answers } = livenessOf(launch.ticket?.liveness)
  const screen = ports.members.screen(launch.tmuxSession, session.name)
  if (screen === null) return null
  if (!showsChoice(screen)) {
    if (session.waiting !== undefined) keep(path, session, undefined)
    return null
  }
  const fingerprint = fingerprintOf(screen)
  const before = session.waiting?.fingerprint === fingerprint ? session.waiting : undefined
  const since = before?.since ?? now.toISOString()
  if (minutesSince(since, now) < promptMinutes) {
    if (before === undefined) keep(path, session, { since, fingerprint })
    return null
  }
  const answer = before?.isAnswered === true ? undefined : answers.find((one) => screen.includes(one.contains))
  const label = `${session.name}: ${labelOf(session.ticket)}`
  if (answer === undefined) {
    const isNew = before?.isReported !== true
    const reported: SessionWait = { ...(before ?? { since, fingerprint }), ...(before?.isAnswered === true ? { isAnswered: true } : {}), isReported: true }
    const told = tellLead(config, ports, session, reported, minutesSince(since, now), machine)
    keep(path, session, told.wait)
    const lines = [...(isNew ? [`${label}: its window has shown a question for ${minutesSince(since, now)} minutes and nothing answers it`] : []), ...(told.line === null ? [] : [told.line])]
    return lines.length === 0 ? null : lines.join('\n')
  }
  try {
    for (const key of answer.keys) ports.members.press(launch.tmuxSession, session.name, key)
  } catch (error) {
    keep(path, session, { since, fingerprint, isReported: true })
    return `${label}: its window shows a question that has an answer set, but the keys could not be pressed: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`
  }
  keep(path, session, { since, fingerprint, isAnswered: true })
  return `${label}: its window showed "${answer.contains}" for ${minutesSince(since, now)} minutes; pressed ${answer.keys.join(', ')}`
}
