import { SCRUM_CLI } from '../cli-path.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { isOpen } from '../requests/model.ts'
import type { OwnerRequest } from '../requests/types.ts'
import { label } from './rules.ts'
import type { Snapshot } from './types.ts'

/**
 * B-JUDGE-NO-REQUEST: an open issue is blocked on a decision, and no open request of this team names it in its `issue`. The owner's inbox lists the team's requests
 * only, so a decision with no request never reaches it. Medium, with the item's ref as the subject.
 * Only this team's requests are read: a team without a `team` filter sees the whole board and can name an item whose request another team filed.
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
