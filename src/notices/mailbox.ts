import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, writeJson } from '../store.ts'
import { isMergeNotice, noticeFrame, type MergeNotice, type OpenPullView } from './gave-up.ts'

/** How long a notice waits for its member's session. One that was not shown by then is not shown at all: the member would be told of a state that is long past. */
export const NOTICE_TTL_MS = 6 * 3_600_000

/** A notice in a member's mailbox. `isDone` is true once it was shown or expired; the record stays while the notice is pending, so the next read of the code host does not make it again. */
type MailRecord = { readonly notice: MergeNotice; readonly queuedAt: string; readonly isDone: boolean }

const MEMBER = /^[A-Za-z0-9_-]{1,64}$/
const memberDir = (dir: string, member: string): string => join(dir, member)
const fileOf = (dir: string, notice: MergeNotice): string => join(memberDir(dir, notice.member), `${notice.key.replace(/[/#@]/g, (char) => encodeURIComponent(char))}.json`)

/** The names of the directories (`wantDirectories`) or of the files in a directory, or none when the path is not a directory: a stray file or directory in the wrong place must not stop the rest. */
function namesIn(path: string, wantDirectories: boolean): readonly string[] {
  try {
    return statSync(path).isDirectory() ? readdirSync(path, { withFileTypes: true }).filter((entry) => (wantDirectories ? entry.isDirectory() : entry.isFile())).map((entry) => entry.name) : []
  } catch {
    return []
  }
}

function readRecord(path: string): MailRecord | null {
  const record = readJson<Partial<MailRecord> | null>(path, null)
  const isShaped = record !== null && typeof record.queuedAt === 'string' && typeof record.isDone === 'boolean' && isMergeNotice(record.notice)
  return isShaped ? (record as MailRecord) : null
}

/**
 * Puts a notice into its member's mailbox (a directory of the team's state, written by the harness from what it read, by nothing else). Returns whether it was new: a notice for the
 * same pull request and commit that waits or was shown already is left as it is.
 */
export function enqueueNotice(dir: string, notice: MergeNotice, now: Date): boolean {
  if (!isMergeNotice(notice) || existsSync(fileOf(dir, notice))) return false
  writeJson(fileOf(dir, notice), { notice, queuedAt: now.toISOString(), isDone: false } satisfies MailRecord)
  return true
}

/**
 * Takes what waits for the member: the fixed frame with one line for each notice, or null when nothing waits. A notice that is taken is marked done (not deleted), and one that
 * waited longer than NOTICE_TTL_MS is marked done without being shown. A file that does not hold a notice of the shape is passed over.
 */
export function takeNotices(dir: string, member: string, now: Date): string | null {
  if (!MEMBER.test(member)) return null
  const taken: MergeNotice[] = []
  for (const name of namesIn(memberDir(dir, member), false)) {
    const record = readRecord(join(memberDir(dir, member), name))
    if (record === null || record.isDone || record.notice.member !== member) continue
    const isExpired = now.getTime() - Date.parse(record.queuedAt) > NOTICE_TTL_MS
    writeJson(fileOf(dir, record.notice), { ...record, isDone: true } satisfies MailRecord)
    if (!isExpired) taken.push(record.notice)
  }
  return taken.length === 0 ? null : noticeFrame(taken.toSorted((a, b) => a.key.localeCompare(b.key)))
}

/**
 * Removes the records of the notices that have ended, shown or not. `reads` holds, for each repository whose open pull requests were read in full this time, those pull requests: a
 * repository that is not in it (it could not be read, or answered that nothing changed) ends nothing. A notice has ended when its pull request is not in the list (it is closed), carries
 * the handoff label again, or has a head that no longer starts with the commit of the notice. One that has not ended stays, so it is not made again; one for the same commit that is
 * made later, from a new comment, is shown anew.
 */
export function settleMailboxes(dir: string, reads: ReadonlyMap<string, readonly OpenPullView[]>, label: string): void {
  for (const member of namesIn(dir, true)) {
    for (const name of namesIn(join(dir, member), false)) {
      const path = join(dir, member, name)
      const record = readRecord(path)
      if (record === null || record.notice.member !== member) {
        rmSync(path, { force: true })
        continue
      }
      const pulls = reads.get(record.notice.repo)
      if (pulls === undefined) continue
      const pull = pulls.find((one) => one.number === record.notice.number)
      if (pull === undefined || pull.labels.includes(label) || !pull.headSha.toLowerCase().startsWith(record.notice.sha)) rmSync(path, { force: true })
    }
  }
}
