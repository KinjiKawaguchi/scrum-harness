import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, writeJson } from '../store.ts'
import { noticeFrame, type MergeNotice } from './gave-up.ts'

/** How long a notice waits for its member's session. One that was not shown by then is not shown at all: the member would be told of a state that is long past. */
export const NOTICE_TTL_MS = 6 * 3_600_000

/** A notice in a member's mailbox. `isDone` is true once it was shown or expired; the record stays while the notice is pending, so the next read of the code host does not make it again. */
type MailRecord = { readonly notice: MergeNotice; readonly queuedAt: string; readonly isDone: boolean }

const MEMBER = /^[A-Za-z0-9_.-]{1,64}$/
const memberDir = (dir: string, member: string): string => join(dir, member)
const fileOf = (dir: string, notice: MergeNotice): string => join(memberDir(dir, notice.member), `${notice.key.replace(/[/#@]/g, (char) => encodeURIComponent(char))}.json`)

function readRecord(path: string): MailRecord | null {
  const record = readJson<Partial<MailRecord> | null>(path, null)
  const isShaped = record !== null && typeof record.queuedAt === 'string' && typeof record.isDone === 'boolean' && typeof record.notice?.key === 'string' && typeof record.notice.member === 'string'
  return isShaped ? (record as MailRecord) : null
}

/**
 * Puts a notice into its member's mailbox (a directory of the team's state, written by the harness from what it read, by nothing else). Returns whether it was new: a notice for the
 * same pull request and commit that waits or was shown already is left as it is.
 */
export function enqueueNotice(dir: string, notice: MergeNotice, now: Date): boolean {
  if (!MEMBER.test(notice.member) || existsSync(fileOf(dir, notice))) return false
  writeJson(fileOf(dir, notice), { notice, queuedAt: now.toISOString(), isDone: false } satisfies MailRecord)
  return true
}

/**
 * Takes what waits for the member: the fixed frame with one line for each notice, or null when nothing waits. A notice that is taken is marked done (not deleted), and one that
 * waited longer than NOTICE_TTL_MS is marked done without being shown.
 */
export function takeNotices(dir: string, member: string, now: Date): string | null {
  if (!MEMBER.test(member) || !existsSync(memberDir(dir, member))) return null
  const taken: MergeNotice[] = []
  for (const name of readdirSync(memberDir(dir, member))) {
    const record = readRecord(join(memberDir(dir, member), name))
    if (record === null || record.isDone) continue
    const isExpired = now.getTime() - Date.parse(record.queuedAt) > NOTICE_TTL_MS
    writeJson(fileOf(dir, record.notice), { ...record, isDone: true } satisfies MailRecord)
    if (!isExpired) taken.push(record.notice)
  }
  return taken.length === 0 ? null : noticeFrame(taken.toSorted((a, b) => a.key.localeCompare(b.key)))
}

/**
 * Removes the records of the notices that are no longer pending (a new commit, the label back, a closed pull request), shown or not. One that is still pending stays, so it is not made
 * again; one that ended and comes back with a new comment is made and shown anew.
 */
export function settleMailboxes(dir: string, pendingKeys: ReadonlySet<string>): void {
  if (!existsSync(dir)) return
  for (const member of readdirSync(dir)) {
    for (const name of readdirSync(join(dir, member))) {
      const path = join(dir, member, name)
      const record = readRecord(path)
      if (record === null || !pendingKeys.has(record.notice.key)) rmSync(path, { force: true })
    }
  }
}
