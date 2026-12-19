import type { PullRequestRead, TicketRead, TicketSource } from '../../ports/index.ts'
import type { GhRun } from './gh.ts'

type RawComment = { readonly body?: unknown; readonly createdAt?: unknown; readonly url?: unknown; readonly authorAssociation?: unknown; readonly author?: { readonly login?: unknown } | null }
type RawCheck = { readonly name?: unknown; readonly context?: unknown; readonly status?: unknown; readonly conclusion?: unknown; readonly state?: unknown }

/** One check of a pull request's rollup as its result: a check run (status, conclusion) or a commit status (state). */
function resultOf(check: RawCheck): 'success' | 'failure' | 'pending' {
  if (typeof check.state === 'string') return check.state === 'SUCCESS' ? 'success' : check.state === 'PENDING' || check.state === 'EXPECTED' ? 'pending' : 'failure'
  if (check.status !== 'COMPLETED') return 'pending'
  return check.conclusion === 'SUCCESS' ? 'success' : 'failure'
}

/** The checks by name; a name that was reported more than once has its last result. */
export function checksOf(rollup: unknown): PullRequestRead['checks'] {
  const entries = Array.isArray(rollup) ? (rollup as readonly RawCheck[]) : []
  return Object.fromEntries(entries.flatMap((check) => (typeof (check.name ?? check.context) === 'string' ? [[String(check.name ?? check.context), resultOf(check)] as const] : [])))
}

/** Tickets and their pull requests through `gh`. Reading fails to null; nothing is written. */
export function githubTicketSource(run: GhRun): TicketSource {
  return {
    read: (repo, number): TicketRead | null => {
      try {
        const issue = JSON.parse(run(['issue', 'view', String(number), '-R', repo, '--json', 'title,body,state,comments,labels'])) as { title?: unknown; body?: unknown; state?: unknown; comments?: unknown; labels?: unknown }
        // `gh issue view` has no field for the issue's own author association (its comments have one); the REST API names it.
        const association = run(['api', `repos/${repo}/issues/${number}`, '--jq', '.author_association']).trim()
        const defaultBranch = run(['repo', 'view', repo, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name']).trim()
        if (typeof issue.title !== 'string' || defaultBranch === '') return null
        const comments = (Array.isArray(issue.comments) ? (issue.comments as readonly RawComment[]) : []).flatMap((comment) =>
          typeof comment.body === 'string' && typeof comment.createdAt === 'string' ? [{ body: comment.body, createdAt: comment.createdAt, authorAssociation: typeof comment.authorAssociation === 'string' ? comment.authorAssociation : '', ...(typeof comment.url === 'string' ? { url: comment.url } : {}) }] : [],
        )
        const labels = (Array.isArray(issue.labels) ? (issue.labels as readonly { name?: unknown }[]) : []).flatMap((one) => (typeof one?.name === 'string' ? [one.name] : []))
        return { title: issue.title, body: typeof issue.body === 'string' ? issue.body : '', isOpen: issue.state === 'OPEN', authorAssociation: association, comments, defaultBranch, labels }
      } catch {
        return null
      }
    },
    baseCommitOf: (repo, branch) => {
      try {
        const commit = run(['api', `repos/${repo}/commits/${branch}`, '--jq', '.sha']).trim()
        return /^[0-9a-f]{40}$/.test(commit) ? commit : null
      } catch {
        return null
      }
    },
    pullRequestOf: (repo, branch) => {
      try {
        const list = JSON.parse(run(['pr', 'list', '-R', repo, '--head', branch, '--state', 'all', '--limit', '1', '--json', 'number,state,labels,statusCheckRollup,comments,headRefOid,body'])) as readonly {
          number?: unknown; state?: unknown; labels?: unknown; statusCheckRollup?: unknown; comments?: unknown; headRefOid?: unknown; body?: unknown
        }[]
        const found = list[0]
        if (found === undefined) return 'none'
        const state = found.state === 'MERGED' ? 'merged' : found.state === 'CLOSED' ? 'closed' : found.state === 'OPEN' ? 'open' : null
        if (typeof found.number !== 'number' || state === null) return null
        const labels = (Array.isArray(found.labels) ? (found.labels as readonly { name?: unknown }[]) : []).flatMap((label) => (typeof label.name === 'string' ? [label.name] : []))
        const comments = (Array.isArray(found.comments) ? (found.comments as readonly RawComment[]) : []).flatMap((comment) =>
          typeof comment.body === 'string' ? [{ author: typeof comment.author?.login === 'string' ? comment.author.login : '', body: comment.body }] : [],
        )
        return { number: found.number, state, labels, checks: checksOf(found.statusCheckRollup), comments, ...(typeof found.headRefOid === 'string' && found.headRefOid !== '' ? { headSha: found.headRefOid } : {}), ...(typeof found.body === 'string' ? { body: found.body } : {}) }
      } catch {
        return null
      }
    },
  }
}
