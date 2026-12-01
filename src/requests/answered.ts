import type { OwnerRequest } from './types.ts'
import { isOpen } from './model.ts'

/** An answered request that waits for the member that filed it. */
export type AnsweredWait = { readonly member: string; readonly id: string; readonly title: string; readonly answeredAt: string; readonly issue?: string }

/** When the owner's answer to a request came (the last message), or null when it is closed or still waits for the answer. */
export const answeredAtOf = (request: OwnerRequest): string | null => (isOpen(request) && request.waiting === 'team' ? (request.messages.at(-1)?.at ?? null) : null)

/** The open requests the owner has answered, with the member that filed each and when the answer came, the oldest answer first. */
export function answeredWaiting(requests: readonly OwnerRequest[]): readonly AnsweredWait[] {
  return requests
    .flatMap((request): AnsweredWait[] => {
      const answeredAt = answeredAtOf(request)
      return answeredAt === null ? [] : [{ member: request.from, id: request.id, title: request.title, answeredAt, ...(request.issue === undefined ? {} : { issue: request.issue }) }]
    })
    .toSorted((a, b) => Date.parse(a.answeredAt) - Date.parse(b.answeredAt))
}

/** For each member, when the latest answer to one of its open requests came. A standby that began before it has a reason to end. */
export function latestAnswers(requests: readonly OwnerRequest[]): ReadonlyMap<string, string> {
  return answeredWaiting(requests).reduce((acc, wait) => new Map([...acc, [wait.member, wait.answeredAt]]), new Map<string, string>())
}

const minutes = (iso: string, now: Date): number => Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 60_000))

/** How long an answer has waited, in words: `45 min`, `3 h`, `1 d 15 h`. */
export function waitedText(iso: string, now: Date): string {
  const total = minutes(iso, now)
  if (total < 60) return `${total} min`
  const hours = Math.floor(total / 60)
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d ${hours % 24} h`
}

/** What `scrum member list` adds to a member's line for each answered request that waits for it: the request and how long the answer has waited. */
export const answeredNote = (waits: readonly AnsweredWait[], now: Date): string => (waits.length === 0 ? '' : ` [answered, waits for it: ${waits.map((wait) => `${wait.id} ${waitedText(wait.answeredAt, now)}`).join(', ')}]`)
