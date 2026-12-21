import type { Config } from '../config.ts'
import type { Conditional, NoticeSource, Ports } from '../ports/index.ts'
import { logError, readJson, tryLock, releaseLock, writeJson, type Paths } from '../store.ts'
import { noticeAccountOf, readNoticeAccount, type NoticeAccount } from './account.ts'
import { pendingNotices, type CommentView, type OpenPullView } from './gave-up.ts'
import { enqueueNotice, settleMailboxes } from './mailbox.ts'

/** The least time between two reads of the code host for the notices. */
export const NOTICE_EVERY_MS = 4 * 60_000

/** How far back the first read of a repository looks, and how far before the last successful read each later one does, so that a comment is seen by more than one read. */
export const FIRST_LOOKBACK_MS = 2 * 3_600_000
export const OVERLAP_MS = 10 * 60_000

/** The comments' time is cut to a bucket of this length, so that the address of the read is the same for the reads within one bucket and its tag answers them (a 304). */
const BUCKET_MS = 10 * 60_000

/** What is kept of a repository between two reads: the tags, the pull requests of the last full read, and the time of the last successful read of the comments. */
type RepoState = { readonly pullsEtag: string | null; readonly pulls: readonly OpenPullView[]; readonly commentsEtag: string | null; readonly commentsSince: string | null; readonly readAt: string | null }
type NoticeState = { readonly at: string; readonly repos: Readonly<Record<string, RepoState>>; /** The kind of account the configured account is, from the latest comment of it that was read */ readonly account?: NoticeAccount }

const EMPTY_REPO: RepoState = { pullsEtag: null, pulls: [], commentsEtag: null, commentsSince: null, readAt: null }

/** The time the comments are read from: the last successful read, minus the overlap, cut down to a bucket; the first read looks back FIRST_LOOKBACK_MS. */
export function sinceOf(readAt: string | null, now: Date): string {
  const from = readAt === null ? now.getTime() - FIRST_LOOKBACK_MS : Date.parse(readAt) - OVERLAP_MS
  return new Date(Math.floor(from / BUCKET_MS) * BUCKET_MS).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

type RepoRead = { readonly state: RepoState; readonly pulls: readonly OpenPullView[]; readonly isFullRead: boolean; readonly comments: readonly CommentView[] }

/** One repository: the list of open pull requests, then the comments. A part that cannot be read leaves what it was (and is logged by the caller), and ends nothing. */
function readRepo(source: NoticeSource, repo: string, before: RepoState, now: Date): RepoRead {
  const pulls: Conditional<readonly OpenPullView[]> = source.openPulls(repo, before.pullsEtag)
  const isFullRead = pulls !== 'unchanged'
  const current = pulls === 'unchanged' ? before.pulls : pulls.value
  const state: RepoState = pulls === 'unchanged' ? before : { ...before, pullsEtag: pulls.etag, pulls: pulls.value }
  const since = sinceOf(before.readAt, now)
  const comments = source.commentsSince(repo, since, before.commentsSince === since ? before.commentsEtag : null)
  if (comments === 'unchanged') return { state: { ...state, readAt: now.toISOString() }, pulls: current, isFullRead, comments: [] }
  return { state: { ...state, commentsEtag: comments.etag, commentsSince: since, readAt: now.toISOString() }, pulls: current, isFullRead, comments: comments.value }
}

/**
 * Reads the code host for the pull requests of the team's members that lost the handoff label, and puts what it finds into the members' mailboxes. It runs at most every
 * NOTICE_EVERY_MS, one process at a time, only for a team with a `mergeNotice` section and a code host that can be read for it, and it never fails its caller: a repository that
 * cannot be read is logged and left as it was, with the time of its last successful read where it was, and it ends no notice. A notice ends only by a full read of the repository's
 * open pull requests (see settleMailboxes); a read that answers `unchanged` is not one.
 */
export function noticeStep(p: Paths, config: Config, now: Date, ports: Pick<Ports, 'notices'>): void {
  const source = ports.notices
  const notice = config.mergeNotice
  if (source === null || notice === undefined || !tryLock(p.noticeLock)) return
  try {
    const stored = readJson<NoticeState | null>(p.noticeState, null)
    if (stored !== null && now.getTime() - Date.parse(stored.at) < NOTICE_EVERY_MS) return
    const repos: Record<string, RepoState> = { ...(stored?.repos ?? {}) }
    const fullReads = new Map<string, readonly OpenPullView[]>()
    let account = readNoticeAccount(p.noticeState)
    for (const repo of config.repos) {
      try {
        const read = readRepo(source, repo, repos[repo] ?? EMPTY_REPO, now)
        repos[repo] = read.state
        if (read.isFullRead) fullReads.set(repo, read.pulls)
        account = noticeAccountOf(read.comments, notice, account)
        for (const found of pendingNotices(read.pulls, read.comments, notice, config.members)) enqueueNotice(p.notices, found, now)
      } catch (error) {
        logError(p, `notices ${repo}`, error)
      }
    }
    settleMailboxes(p.notices, fullReads, notice.label)
    writeJson(p.noticeState, { at: now.toISOString(), repos, ...(account === null ? {} : { account }) } satisfies NoticeState)
  } catch (error) {
    logError(p, 'notices', error)
  } finally {
    releaseLock(p.noticeLock)
  }
}
