import { label } from '../board/rules.ts'
import type { Snapshot } from '../board/types.ts'
import { shortRepo, type Config } from '../config.ts'
import { answeredAtOf } from '../requests/answered.ts'
import { isOpen } from '../requests/model.ts'
import type { OwnerRequest } from '../requests/types.ts'

const REQUEST_ID = /^r-\d{8}-\d{6}-[a-z0-9]{4}$/
const ITEM_REF = /^(?:[A-Za-z0-9._-]+\/)?([A-Za-z0-9._-]*)#([1-9]\d{0,8})$/
const WAITS_FOR = /^waits for (\S+)$/i

/**
 * What a standby reason of the form `waits for <ref>` waits for, as a reference the board and the requests know: a request id, or an issue or a pull request as
 * `<repo>#<n>` (`<owner>/<repo>#<n>` and a bare `#<n>` of the team's repository are the same). Null for any other reason: a role, a budget, a sentence. The harness
 * reads nothing but this form; a member's own words are never read to guess a wait.
 */
export function waitRefOf(reason: string, config: Config): string | null {
  const ref = WAITS_FOR.exec(reason.trim())?.[1]
  if (ref === undefined) return null
  if (REQUEST_ID.test(ref)) return ref
  const item = ITEM_REF.exec(ref)
  if (item === null) return null
  return `${item[1] === '' ? shortRepo(config.defaultRepo) : shortRepo(item[1] ?? '')}#${item[2]}`
}

/**
 * Whether what a member waits for has come: a request that is answered or closed, an issue that is closed, or a pull request that is merged or closed. What cannot be
 * found (a request or an item the copy does not hold) is not taken as done, so the standby stays until the lead ends it or it runs out.
 */
export function isWaitOver(ref: string, snapshot: Snapshot | null, requests: readonly OwnerRequest[]): boolean {
  if (REQUEST_ID.test(ref)) {
    const request = requests.find((one) => one.id === ref)
    return request !== undefined && (!isOpen(request) || answeredAtOf(request) !== null)
  }
  return (snapshot?.items ?? []).some((item) => label(item) === ref && item.state !== null && item.state !== 'OPEN')
}

/**
 * The issues a wait stands for: the issue itself, the issue a pull request closes, or the issue a request names. The member holds one of them In Progress while it
 * waits, so it is not a second item when the dispatch hands it another one.
 */
export function waitedIssues(ref: string, snapshot: Snapshot | null, requests: readonly OwnerRequest[]): ReadonlySet<string> {
  if (REQUEST_ID.test(ref)) {
    const issue = requests.find((one) => one.id === ref)?.issue?.match(ITEM_REF)
    return new Set(issue === null || issue === undefined ? [] : [`${shortRepo(issue[1] ?? '')}#${issue[2]}`])
  }
  const found = (snapshot?.items ?? []).filter((item) => label(item) === ref)
  return new Set([ref, ...found.flatMap((item) => (item.kind === 'pr' && item.closes !== undefined ? [item.closes] : []))])
}
