import { makeFinding, type Finding } from '../findings/types.ts'
import type { TakenNotice } from '../notices/task-taken.ts'
import { printable } from '../talk/text-rule.ts'
import type { TicketSession } from '../tickets/sessions.ts'

/** How long a holder has to read that a task was taken from them. */
export const UNREAD_MS = 30 * 60_000

/**
 * M-TASK-TAKEN-UNREAD (agency#5607): a task was taken from an agent that has not read the notice for `UNREAD_MS`, because it has no session or does not answer. The
 * lead decides who saves the work; the harness does not know which worktree of a member holds it, so it names one for a ticket session alone.
 */
export function lintTaken(notices: readonly TakenNotice[], sessions: readonly TicketSession[], now: Date): readonly Finding[] {
  return notices.flatMap((notice) => {
    const released = notice.released
    const holder = notice.to.find((reader) => reader.role === 'holder' && reader.readAt === undefined)
    if (released === undefined || holder === undefined || now.getTime() - Date.parse(released.at) < UNREAD_MS) return []
    const name = printable(holder.name, 200)
    const worktree = sessions.find((session) => session.name === holder.name)?.worktree
    return [
      makeFinding({
        rule: 'M-TASK-TAKEN-UNREAD',
        subject: notice.ref,
        severity: 'medium',
        message: `${notice.ref} was taken from ${name}, which has not read the notice${worktree === undefined ? '' : ` (its worktree is ${printable(worktree, 400)})`}`,
        fix: `Decide who saves the work ${name} had on it, then acknowledge this finding`,
      }),
    ]
  })
}
