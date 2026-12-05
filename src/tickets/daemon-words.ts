import type { PullRequestComment } from '../ports/index.ts'

/** A login as GitHub compares it: without case, and a bot's `[bot]` suffix (which some readings of a comment's author leave off) set aside. */
const loginKey = (login: string): string => login.toLowerCase().replace(/\[bot\]$/, '')

/**
 * The merge daemon's words about a pull request it gave back: the newest comment, with text, whose author is one of `logins`. On a public repository anyone can
 * comment, and these words reach a session as what it must fix first, so a comment of any other author is not taken. Undefined when no login is listed or
 * none of them has commented.
 */
export function daemonWords(comments: readonly PullRequestComment[], logins: readonly string[]): string | undefined {
  const known = new Set(logins.map(loginKey))
  return comments.findLast((comment) => comment.body.trim() !== '' && known.has(loginKey(comment.author)))?.body
}
