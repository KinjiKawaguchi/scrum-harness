import { SCRUM_CLI } from '../cli-path.ts'
import { teamNamesOf, type Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { StateMark } from '../team/state-log.ts'
import { baseName } from '../usage/attribution.ts'
import { sharedTicketAgentOf } from '../tickets/shared-agent.ts'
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
function lastTouchedAt(item: BoardItem, items: readonly BoardItem[]): Date | null {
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
 * works on its own item and has no activity of that name), is left to the rule about a running ticket session.
 */
export function lintDoingUntouched(snapshot: Snapshot | null, marks: readonly StateMark[], config: Config, now: Date): readonly Finding[] {
  const items = snapshot?.items ?? []
  const members = new Set(teamNamesOf(config))
  const limit = now.getTime() - config.doingStaleHours * HOUR_MS
  return items.flatMap((item) => {
    if (item.kind !== 'issue' || item.state !== 'OPEN' || item.status !== config.statuses.doing || isEpic(item, items)) return []
    if (item.assignee === null || !members.has(item.assignee) || item.assignee === sharedTicketAgentOf(config)) return []
    const touched = lastTouchedAt(item, items)
    if (touched === null || touched.getTime() > limit) return []
    const active = lastActiveAt(marks, item.assignee, now)
    if (active !== null && active.getTime() > limit) return []
    const hours = Math.floor((now.getTime() - touched.getTime()) / HOUR_MS)
    return [
      makeFinding({
        rule: 'T-DOING-UNTOUCHED',
        subject: label(item),
        severity: 'medium',
        message: `${label(item)} is In Progress for ${item.assignee}, but nothing touched it for ${hours} hours (no update of the issue or its pull request, and ${item.assignee} was not busy)`,
        fix: `${fixWith(config, item, 'setStatus', config.statuses.next, `Set Status to ${config.statuses.next}`)} to hand it back (and clear the assignee), or say in the issue what is happening: ${SCRUM_CLI} board take ${label(item)} --as ${item.assignee} when ${item.assignee} goes on with it`,
      }),
    ]
  })
}
