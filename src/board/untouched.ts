import { SCRUM_CLI } from '../cli-path.ts'
import { isAssignedTo, teamMemberNamed, type Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { isTeamOfOneEpic } from '../tickets/epic-sharing.ts'
import { isInTeamEpicScope } from '../tickets/scope.ts'
import type { StateMark } from '../team/state-log.ts'
import { baseName } from '../usage/attribution.ts'
import { sharedTicketAgentOf } from '../tickets/shared-agent.ts'
import { itemsByRef } from './priority.ts'
import { fixWith, isEpic, label } from './rules.ts'
import type { BoardItem, Snapshot } from './types.ts'

const HOUR_MS = 60 * 60 * 1000

/**
 * When the member's session was last doing something (busy or waiting), as far as the marks of its sessions say: the end of its last such stretch, or now
 * when the latest mark of any of its sessions is such a state. Null when the marks hold no such stretch of the member.
 */
export function lastActiveAt(marks: readonly StateMark[], name: string, now: Date): Date | null {
  const own = marks.filter((mark) => baseName(mark.name) === name).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  let last: Date | null = null
  own.forEach((mark, index) => {
    if (mark.state !== 'busy' && mark.state !== 'waiting') return
    const next = own[index + 1]
    const end = next === undefined ? now : new Date(Date.parse(next.at))
    if (last === null || end.getTime() > last.getTime()) last = end
  })
  return last
}

/** The latest time of any sign on the item: its own update, and the update of each pull request that closes it. Null when none was read. */
export function lastTouchedAt(item: BoardItem, items: readonly BoardItem[]): Date | null {
  const own = label(item)
  const times = [item, ...items.filter((one) => one.kind === 'pr' && one.state !== 'CLOSED' && one.closes === own)]
    .flatMap((one) => (one.updatedAt === undefined ? [] : [Date.parse(one.updatedAt)]))
    .filter((time) => !Number.isNaN(time))
  return times.length === 0 ? null : new Date(Math.max(...times))
}

/**
 * T-DOING-UNTOUCHED: an open In Progress item (not an epic) held by a member of the team has had no sign for `doingStaleHours` hours: no update of the issue or of
 * a pull request that closes it, and its assignee's session has done nothing in that time. Work in progress has one owner who is working on it. It goes away when
 * the item is touched or the assignee is busy. An item held by someone who is no member (a login), or by the ticket agent that all ticket sessions share (each session
 * works on its own item and has no activity of that name), is left to the rule about a running ticket session, except in a team made for one Epic (`launch.ticket.epic`,
 * with no `epics`): the team answers for the work under its Epic, so an item under it that is held by a non-member, that no session in `held` works on, and that nothing
 * touched for that long is raised too, as nothing says that anybody works on it.
 */
export function lintDoingUntouched(snapshot: Snapshot | null, marks: readonly StateMark[], config: Config, now: Date, held: ReadonlySet<string> = new Set()): readonly Finding[] {
  const items = snapshot?.items ?? []
  const limit = now.getTime() - config.doingStaleHours * HOUR_MS
  const ticket = config.launch?.ticket
  const itemOf = itemsByRef(items)
  const isUnderTeamEpic = (item: BoardItem): boolean => ticket !== undefined && isTeamOfOneEpic(ticket) && isInTeamEpicScope(item, ticket, itemOf)
  return items.flatMap((item) => {
    if (item.kind !== 'issue' || item.state !== 'OPEN' || item.status !== config.statuses.doing || isEpic(item, items)) return []
    if (item.assignee === null || isAssignedTo(item.assignee, sharedTicketAgentOf(config))) return []
    const member = teamMemberNamed(config, item.assignee)
    const isMember = member !== undefined
    if (!isMember && (held.has(label(item)) || !isUnderTeamEpic(item))) return []
    const touched = lastTouchedAt(item, items)
    if (touched === null || touched.getTime() > limit) return []
    const active = member === undefined ? null : lastActiveAt(marks, member, now)
    if (active !== null && active.getTime() > limit) return []
    const hours = Math.floor((now.getTime() - touched.getTime()) / HOUR_MS)
    const sign = isMember ? `${item.assignee} was not busy` : `no ticket session works on it`
    return [
      makeFinding({
        rule: 'T-DOING-UNTOUCHED',
        subject: label(item),
        severity: 'medium',
        message: `${label(item)} is In Progress for ${item.assignee}, but nothing touched it for ${hours} hours (no update of the issue or its pull request, and ${sign})`,
        fix: `${fixWith(config, item, 'setStatus', config.statuses.next, `Set Status to ${config.statuses.next}`)} to hand it back (and clear the assignee)${isMember ? `, or say in the issue what is happening: ${SCRUM_CLI} board take ${label(item)} --as ${item.assignee} when ${item.assignee} goes on with it` : `, so that the dispatch takes it; or, if ${item.assignee} works on it, say in the issue what is happening`}`,
      }),
    ]
  })
}
