import type { PullRequestComment } from '../ports/index.ts'

/** A login as GitHub compares it: without case, and a bot's `[bot]` suffix (which some readings of a comment's author leave off) set aside. */
const loginKey = (login: string): string => login.toLowerCase().replace(/\[bot\]$/, '')

/**
 * The merge daemon's words about a pull request it gave back: the newest comment, with text, whose author is one of `logins` and, when `start` is given, whose text
 * starts with it (without case). On a public repository anyone can comment, and these words reach a session as what it must fix first, so a comment of any other
 * author is not taken. The daemon and the sessions often write as one login, so `start` is what keeps a session's own comment (`head: <sha>`) from passing for the
 * daemon's. Undefined when no login is listed or none of them has commented.
 */
export function daemonWords(comments: readonly PullRequestComment[], logins: readonly string[], start?: string): string | undefined {
  const known = new Set(logins.map(loginKey))
  const prefix = start?.toLowerCase()
  const isDaemons = (comment: PullRequestComment): boolean =>
    comment.body.trim() !== '' && known.has(loginKey(comment.author)) && (prefix === undefined || comment.body.trimStart().toLowerCase().startsWith(prefix))
  return comments.findLast(isDaemons)?.body
}
