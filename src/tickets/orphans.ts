import type { Snapshot } from '../board/types.ts'
import { isOpenIssue } from '../dispatch/choose.ts'
import type { Config } from '../config.ts'
import { readJson, writeJson } from '../store.ts'
import { resolveTicket } from './resolve.ts'
import type { TicketSession } from './sessions.ts'

/** Board items a ticket session was started for that no session works on any more, by the item's reference, and since when a refresh has seen it so. */
export type Orphans = Readonly<Record<string, string>>

export const readOrphans = (path: string): Orphans => readJson<Orphans>(path, {})

/** How long an item may be In Progress for the team's member with no session before the finding M-TICKET-ORPHAN says so (a merge takes a while to move the item). */
export const ORPHAN_MINUTES = 60

/**
 * The items In Progress for a member the team's sessions are started for (`dispatch.as`, and the members its areas name), of a repository of the team, that have neither a session record nor a window: work that
 * a session was started for and that nothing carries on. Keeps the time each was first seen so, and drops those that are not so any more.
 */
export function watchOrphans(config: Config, snapshot: Snapshot, sessions: readonly TicketSession[], windows: readonly string[], path: string, now: Date): void {
  const ticket = config.launch?.ticket
  const member = ticket?.dispatch?.as
  if (ticket === undefined || member === undefined) return
  const members = new Set([member, ...(ticket.areas ?? []).flatMap((area) => (area.as === undefined ? [] : [area.as]))])
  const previous = readOrphans(path)
  const next: Record<string, string> = {}
  for (const item of snapshot.items) {
    if (!isOpenIssue(item, config) || item.status !== config.statuses.doing || !members.has(item.assignee ?? '')) continue
    const found = resolveTicket(config, ticket, `${item.repo}#${item.number}`, sessions)
    if ('problem' in found || sessions.some((one) => one.name === found.name) || windows.includes(found.name)) continue
    const ref = `${found.ref.repo}#${found.ref.number}`
    next[ref] = previous[ref] ?? now.toISOString()
  }
  if (JSON.stringify(previous) !== JSON.stringify(next)) writeJson(path, next)
}
