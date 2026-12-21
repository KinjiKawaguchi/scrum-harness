import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { readJson } from '../store.ts'
import { isFromTrain, type CommentView } from './gave-up.ts'

/** The kind of account the code host says the configured merge-notice account is, as the latest comment it wrote that was read says. */
export type NoticeAccount = { readonly id: number; readonly login: string; readonly type: string; readonly at: string }

const isAccount = (value: unknown): value is NoticeAccount => {
  const one = value as Partial<Record<keyof NoticeAccount, unknown>> | null
  return typeof one === 'object' && one !== null && Number.isSafeInteger(one.id) && typeof one.login === 'string' && typeof one.type === 'string' && typeof one.at === 'string'
}

/** What was kept of the account (null when none, or when the file does not hold one). */
export const readNoticeAccount = (path: string): NoticeAccount | null => {
  const stored = readJson<{ readonly account?: unknown } | null>(path, null)?.account
  return isAccount(stored) ? stored : null
}

/**
 * The account the latest comment of the configured account came from, when `comments` hold one that says what kind of account wrote it; else what was known (`known`). A comment of
 * another account is not looked at, and an older comment does not replace a newer one.
 */
export function noticeAccountOf(comments: readonly CommentView[], config: NonNullable<Config['mergeNotice']>, known: NoticeAccount | null): NoticeAccount | null {
  return comments
    .filter((comment) => comment.authorType !== undefined && isFromTrain(comment, config))
    .reduce<NoticeAccount | null>((latest, comment) => (latest !== null && latest.at >= comment.createdAt ? latest : { id: comment.authorId, login: comment.author, type: comment.authorType ?? '', at: comment.createdAt }), known)
}

/**
 * M-NOTICE-ACCOUNT: the merge notices are trusted from an account that is not a GitHub App's bot. A comment of a `User` account says that the account wrote it, and any session that
 * works as that account can write the same comment, so the notice does not prove that the merge daemon did. It goes away when the daemon comments as its own App and
 * `mergeNotice.ids` names the App's bot; the finding is raised only for the account the configuration trusts now.
 */
export function lintNoticeAccount(account: NoticeAccount | null, config: Config): readonly Finding[] {
  const notice = config.mergeNotice
  if (notice === undefined || account === null || account.type === 'Bot' || !isFromTrain({ author: account.login, authorId: account.id }, notice)) return []
  return [
    makeFinding({
      rule: 'M-NOTICE-ACCOUNT',
      subject: 'mergeNotice',
      severity: 'low',
      message: `The merge notices are trusted from an account of the kind ${account.type}, not from a GitHub App's bot: it says whose account wrote a comment, and does not say that the merge daemon did`,
      fix: 'Have the merge daemon comment as a GitHub App of its own (the mergeNotice paragraph of the README), then set mergeNotice.ids to the id of the bot of the App (gh api "users/<app slug>%5Bbot%5D" --jq .id)',
    }),
  ]
}
