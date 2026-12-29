import type { Config } from '../config.ts'
import type { PassCheckSource, PullComment, PullCommit, PullEvent } from '../ports/pass-check.ts'

/** What `scrum pass check` answers: 0 the pull request may go on a lead train, 1 it may not (and why), 2 something could not be read (and what). */
export type PassCheck = { readonly code: 0 | 1 | 2; readonly line: string; /** The whole head that a ready answer was given for: the one the check read, which a push since the list of open pull requests may have changed */ readonly head?: string; /** Why the go does not hold, when the pull request carries the label and the go is what is wrong: the go came after the label, or the head moved after the go */ readonly goOrder?: GoOrder }

/** What is wrong with the order of the go, the label and the head: `after-label` the go that names the head was written after the label was put on; `moved` the go names another commit, or the branch was force-pushed after the label. */
export type GoOrder = { readonly kind: 'after-label' | 'moved'; /** When the label was last put on (ISO 8601) */ readonly labelAt: string; /** When the go was written; null when the branch was force-pushed */ readonly goAt: string | null }

const CLOSING = /\b(close[sd]?|fix(e[sd])?|resolve[sd]?):? +#([0-9]+)/gi
const HEX = /[0-9a-f]{8,40}/g
const HAS_HEX = /[0-9a-f]{8}/
const VERDICT = /^\s*(PASS|FAIL) \(([^)]*)\) at ([0-9a-f]{8,40})/
const PASS_WORD = /(^|[^A-Za-z0-9_])PASS([^A-Za-z0-9_]|$)/

const ok = (line: string, head: string): PassCheck => ({ code: 0, line, head })
const no = (line: string, goOrder?: GoOrder): PassCheck => ({ code: 1, line, ...(goOrder === undefined ? {} : { goOrder }) })
const unknown = (what: string): PassCheck => ({ code: 2, line: `not known: ${what} cannot be read` })

/** The label that hands a pull request to the merge train, when the command is not given another. */
export const DEFAULT_HANDOFF_LABEL = 'merge-ready'
/** The label of a pull request that fixes a red main branch, which a merge train takes before any other. */
export const FIX_MAIN_LABEL = 'fix-main'
/** The label by which a person keeps a pull request off every merge train, whatever else it carries. */
export const HOLD_LABEL = 'hold'

/** The issues the body of a pull request closes (`Closes #12`, `Fixes #12`, `Resolves #12`), each once, in order. */
export function closingIssues(body: string): readonly number[] {
  return [...new Set([...body.matchAll(CLOSING)].map((match) => Number(match[3])))].toSorted((a, b) => a - b)
}

/** Whether `named` (hexadecimal, 8 to 40 characters) begins one of the commits. */
const namesAny = (named: string, commits: readonly string[]): boolean => commits.some((sha) => sha.startsWith(named))

/**
 * Whether the go names the commit that was checked. The go is the newest comment by the one who put the handoff label on (the newest such event) that names a commit
 * (8 or more hexadecimal characters) and is not newer than that event; it names the commit when one of the commits it names begins one of `commits` (the newest commit that is not a merge of main, and the head: a go comes before the label,
 * so a head it names was pushed before the label). A force-push after the label voids it.
 */
function goNamesCommit(events: readonly PullEvent[], comments: readonly PullComment[], commits: readonly string[]): { readonly ok: true } | { readonly ok: false; readonly why: string; readonly order?: GoOrder } {
  const label = events.filter((event) => event.kind === 'label').toSorted((a, b) => a.at.localeCompare(b.at)).at(-1)
  if (label === undefined) return { ok: false, why: 'no event of the handoff label is found, so the go is not known' }
  if (events.some((event) => event.kind === 'force' && event.at > label.at)) return { ok: false, why: 'the branch was force-pushed after the label, which voids the go', order: { kind: 'moved', labelAt: label.at, goAt: null } }
  const goes = comments.filter((comment) => comment.author === label.actor && HAS_HEX.test(comment.body)).toSorted((a, b) => a.at.localeCompare(b.at))
  const namesHead = (comment: PullComment): boolean => (comment.body.match(HEX) ?? []).some((one) => namesAny(one, commits))
  const go = goes.filter((comment) => comment.at <= label.at).at(-1)
  if (go !== undefined && namesHead(go)) return { ok: true }
  const why = `no go names the head ${commits[1]?.slice(0, 8) ?? ''} (the go is the newest comment of ${label.actor} before the label that names a commit)`
  const late = goes.find((comment) => comment.at > label.at && namesHead(comment))
  if (late !== undefined) return { ok: false, why, order: { kind: 'after-label', labelAt: label.at, goAt: late.at } }
  return { ok: false, why, ...(go === undefined ? {} : { order: { kind: 'moved', labelAt: label.at, goAt: go.at } as const }) }
}

/**
 * The newest commit that is not a merge of the base branch into the pull request: a commit with two parents, the second of which the base branch already has. A merge of
 * another branch, or of a commit the base branch does not have, counts as a real commit. The daemon also asks that the merge's tree be the plain merge of its two parents,
 * which the code host's reads do not show, so a merge of main whose conflicts were resolved by hand is left out here and counts there. Null when a read could not be made.
 */
function newestRealCommit(source: PassCheckSource, repo: string, base: string, commits: readonly PullCommit[], head: string): string | null {
  for (const commit of [...commits].reverse()) {
    if (commit.parents.length !== 2) return commit.sha
    const onBase = source.isOnBranch(repo, base, commit.parents[1] as string)
    if (onBase === null) return null
    if (!onBase) return commit.sha
  }
  return head
}

/** The newest verdict of a configured reader that names the head or the newest real commit: whether it is a PASS. A later FAIL takes a PASS back. */
function readerPassed(comments: readonly PullComment[], readers: readonly string[], commits: readonly string[]): boolean {
  const verdicts = comments
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .flatMap((comment) => {
      const match = VERDICT.exec(comment.body)
      return match !== null && readers.includes(match[2] ?? '') ? [{ verdict: match[1], sha: match[3] ?? '' }] : []
    })
    .filter((one) => namesAny(one.sha, commits))
  return verdicts.at(-1)?.verdict === 'PASS'
}

/** Whether the body of an issue has a line that names one of the readers and says PASS. */
const asksReader = (body: string, readers: readonly string[]): boolean =>
  body.split('\n').some((line) => PASS_WORD.test(line) && readers.some((reader) => line.toLowerCase().includes(reader.toLowerCase())))

/** Whether a pull request carries a label: the code host takes `Hold` and `hold` for one label, so does the check. */
export const carries = (labels: readonly string[], label: string): boolean => labels.some((one) => one.toLowerCase() === label.toLowerCase())

/**
 * Whether a pull request may go on a lead train, from the code host's state alone: it is open, not a draft, from a branch of the repository, carries the handoff label and not the hold label, a go that
 * names its newest commit stands, and, when an issue it closes asks for a reader, the reader's newest verdict naming it is a PASS. The signature of a verdict and the
 * lead's own note are not looked at here. The reads that cannot be made are said as such (code 2) and never taken as ready.
 */
export function checkPass(config: Config, source: PassCheckSource, target: { readonly repo: string; readonly number: number }, label: string = DEFAULT_HANDOFF_LABEL): PassCheck {
  const gate = config.readerGate
  const name = `${target.repo}#${target.number}`
  if (gate === undefined) return no(`not ready: this team has no readerGate section (it names the readers and the repositories)`)
  if (!gate.repos.some((repo) => repo.toLowerCase() === target.repo.toLowerCase())) return no(`not ready: ${target.repo} is not one of readerGate.repos`)
  const pull = source.pull(target.repo, target.number)
  if (pull === null) return unknown(name)
  if (pull.state !== 'open') return no(`not ready: ${name} is ${pull.state}`)
  if (pull.isDraft || !pull.isSameRepo) return no(`not ready: ${name} is ${pull.isDraft ? 'a draft' : 'from a fork'}`)
  if (!carries(pull.labels, label)) return no(`not ready: ${name} does not carry ${label}`)
  if (carries(pull.labels, HOLD_LABEL)) return no(`not ready: ${name} is held by the label ${HOLD_LABEL}`)
  const commits = source.commits(target.repo, target.number)
  const events = source.events(target.repo, target.number, label)
  const comments = source.comments(target.repo, target.number)
  if (commits === null || events === null || comments === null) return unknown(`the commits, events or comments of ${name}`)
  const real = newestRealCommit(source, target.repo, pull.baseRef, commits, pull.headSha)
  if (real === null) return unknown(`whether the merges of ${name} are merges of ${pull.baseRef}`)
  const go = goNamesCommit(events, comments, [real, pull.headSha])
  if (!go.ok) return no(`not ready: ${name}: ${go.why}`, go.order)
  const asks: number[] = []
  for (const issue of closingIssues(pull.body)) {
    const body = source.issueBody(target.repo, issue)
    if (body === null) return unknown(`issue #${issue}`)
    if (asksReader(body, gate.readers)) asks.push(issue)
  }
  if (asks.length > 0 && !readerPassed(comments, gate.readers, [pull.headSha, real])) {
    return no(`not ready: ${name}: the issue ${asks.map((issue) => `#${issue}`).join(' ')} asks for the PASS of ${gate.readers.join(' or ')}, and no newest verdict of theirs naming ${pull.headSha.slice(0, 8)} is a PASS`)
  }
  return ok(`ready: ${name} at ${pull.headSha.slice(0, 8)} carries ${label}, a go names ${real.slice(0, 8)}${asks.length === 0 ? '' : `, and the PASS of the reader stands`}`, pull.headSha)
}
