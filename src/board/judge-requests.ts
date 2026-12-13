import { SCRUM_CLI } from '../cli-path.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { isOpen } from '../requests/model.ts'
import type { OwnerRequest } from '../requests/types.ts'
import { label } from './rules.ts'
import type { Snapshot } from './types.ts'

/**
 * B-JUDGE-NO-REQUEST: an open issue is blocked on a decision, and no open request names it in its `issue`. A decision with no request never reaches the owner's inbox.
 * Medium, with the item's ref as the subject. The requests are those of the whole org (a member's request goes to the team its node files it in, which need not be the
 * team that holds the item), so one that any team of the org filed counts.
 */
export function lintDecisionsWithoutRequest(snapshot: Snapshot, requests: readonly OwnerRequest[], config: Config): readonly Finding[] {
  const named = new Set(requests.filter(isOpen).flatMap((request) => (request.issue === undefined ? [] : [request.issue])))
  return snapshot.items
    .filter((item) => item.kind === 'issue' && item.state === 'OPEN' && item.number !== null && item.reason === config.reasonJudge && !config.excludeAuthors.includes(item.author ?? ''))
    .filter((item) => !named.has(label(item)))
    .map((item) =>
      makeFinding({
        rule: 'B-JUDGE-NO-REQUEST',
        subject: label(item),
        severity: 'medium',
        message: `${label(item)} is blocked on "${config.reasonJudge}" but no open request names it, so it does not reach ${config.ownerLabel}'s inbox`,
        fix: `File a request with an explanation for it (${SCRUM_CLI} request add, with "issue":"${label(item)}"), or clear the reason`,
      }),
    )
}
