import type { Config } from '../config.ts'
import { loadSnapshot } from '../board/snapshot.ts'
import { isOnBudgetHold, pruneStandby, readStandby } from '../members/standby.ts'
import { readJson, writeJson, type Paths } from '../store.ts'
import type { Inbox } from '../talk/wait.ts'
import { answeredWaiting, latestAnswers } from './answered.ts'
import { answeredMessage } from './rules.ts'
import { readRequests } from './store.ts'

/** The inbox looks at the requests at most this often: the watch polls every 2 seconds, and an answer that is a few seconds late is not late. */
export const ANSWER_POLL_MS = 10_000

/** For each request, the answer a member was woken with (the time of the answer), so that one answer wakes once and a follow-up answer wakes again. */
type Told = Readonly<Record<string, string>>

/**
 * What wakes the member that filed a request when the owner answers it, in the same watch that looks for the owner's messages: the text of the answer and what to do
 * with it, once for each answer. The member is not left to wait for the team's lead, who is woken by R-ANSWERED, and an idle session started by the harness is
 * reached. A standby that began before the answer ends with it. A member on a budget hold is not woken (the hold is there to keep it quiet; the answer is listed
 * in `scrum member list` and woken for when the hold ends). Nothing is said of a request the member has closed.
 */
export function answeredInbox(p: Paths, config: Config, member: string, clock: () => Date = () => new Date()): Inbox {
  let last = 0
  return () => {
    const now = clock()
    if (now.getTime() - last < ANSWER_POLL_MS) return null
    last = now.getTime()
    const requests = readRequests(p)
    const answered = answeredWaiting(requests).filter((wait) => wait.member === member)
    if (answered.length === 0) return null
    const snapshot = loadSnapshot(p)
    pruneStandby(p.memberStandby, snapshot, config, now, latestAnswers(requests))
    if (isOnBudgetHold(readStandby(p.memberStandby), snapshot, config, member, now)) return null
    const told = readJson<Told>(p.requestsTold, {})
    const fresh = answered.filter((wait) => told[wait.id] !== wait.answeredAt)
    if (fresh.length === 0) return null
    const open = new Set(answered.map((wait) => wait.id))
    writeJson(p.requestsTold, { ...Object.fromEntries(Object.entries(told).filter(([id]) => open.has(id))), ...Object.fromEntries(fresh.map((wait) => [wait.id, wait.answeredAt])) })
    return fresh.flatMap((wait) => requests.filter((request) => request.id === wait.id)).map((request) => answeredMessage(request, config)).join('\n\n')
  }
}
