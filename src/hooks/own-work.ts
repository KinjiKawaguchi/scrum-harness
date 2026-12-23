import { label, isEpic } from '../board/rules.ts'
import type { Snapshot } from '../board/types.ts'
import { isAssignedTo, type Config } from '../config.ts'
import { readerWork } from '../readergate/rules.ts'
import type { ReaderRecord } from '../readergate/record.ts'

const MOST_NAMED = 8
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 100)

const named = (lines: readonly string[]): readonly string[] => [...lines.slice(0, MOST_NAMED), ...(lines.length > MOST_NAMED ? [`- and ${lines.length - MOST_NAMED} more`] : [])]

/**
 * What a member reads when its session starts: the open issues the board has assigned to it that are being done or are next, the one it is doing first. An epic is left out, since it
 * is not work of one member. Empty when there is none or the board copy has not been read: the member is told nothing of the team's findings, which are the lead's.
 */
export function ownItemsText(snapshot: Snapshot | null, config: Config, member: string): string {
  const items = snapshot?.items ?? []
  const rank = (status: string | null | undefined): number => (status === config.statuses.doing ? 0 : 1)
  const own = items
    .filter((item) => item.kind === 'issue' && item.state === 'OPEN' && isAssignedTo(item.assignee, member) && (item.status === config.statuses.doing || item.status === config.statuses.next) && !isEpic(item, items))
    .toSorted((a, b) => rank(a.status) - rank(b.status) || (a.number ?? 0) - (b.number ?? 0))
  if (own.length === 0) return ''
  return [`scrum-harness: your items on the board (${own.length})`, ...named(own.map((item) => `- ${label(item)} (${item.status}): ${oneLine(item.title)}`))].join('\n')
}

/** What a reader reads when its session starts: the pull requests that wait for a reader's PASS at their head, the oldest first. Empty when none waits or no read has been made. */
export function owedReviewsText(record: ReaderRecord | null): string {
  const work = readerWork(record)
  if (work.length === 0) return ''
  return [`scrum-harness: pull requests that wait for your PASS (${work.length})`, ...named(work.map((line) => `- ${line}`))].join('\n')
}
