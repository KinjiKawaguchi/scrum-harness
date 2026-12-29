import type { PassCheckSource, PullComment, PullCommit, PullEvent } from '../../ports/pass-check.ts'
import type { GhRun } from './gh.ts'

const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,200}$/
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

/** The lines `gh api --paginate --jq '... | @json'` prints, one JSON value each; null when the call fails or a line is not JSON. */
function linesOf(run: GhRun, path: string, filter: string): readonly Record<string, unknown>[] | null {
  try {
    const out = run(['api', path, '--paginate', '--jq', filter])
    return out.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as Record<string, unknown>)
  } catch {
    return null
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The reads of a pull request for the check of a lead train, through `gh api` (the REST interface: it does not spend GraphQL points). */
export function githubPassCheck(run: GhRun): PassCheckSource {
  return {
    pull: (repo, number) => {
      try {
        const raw = JSON.parse(run(['api', `repos/${repo}/pulls/${number}`])) as Record<string, unknown>
        const head = raw.head as { sha?: unknown; repo?: { full_name?: unknown } | null } | null
        const base = raw.base as { repo?: { full_name?: unknown } | null } | null
        const sha = head?.sha
        const baseRef = (raw.base as { ref?: unknown } | null)?.ref
        if (typeof sha !== 'string' || typeof baseRef !== 'string' || !BRANCH.test(baseRef) || (raw.state !== 'open' && raw.state !== 'closed')) return null
        const labels = Array.isArray(raw.labels) ? raw.labels.map((one) => text((one as { name?: unknown } | null)?.name)).filter((name) => name !== '') : []
        const headRepo = text(head?.repo?.full_name).toLowerCase()
        return { state: raw.merged === true ? 'merged' : raw.state, isDraft: raw.draft === true, isSameRepo: headRepo !== '' && headRepo === text(base?.repo?.full_name).toLowerCase(), headSha: sha, baseRef, labels, body: text(raw.body) }
      } catch {
        return null
      }
    },
    commits: (repo, number): readonly PullCommit[] | null => {
      const found = linesOf(run, `repos/${repo}/pulls/${number}/commits?per_page=100`, '.[] | {sha: .sha, parents: [.parents[].sha]} | @json')
      return found === null ? null : found.map((one) => ({ sha: text(one.sha), parents: Array.isArray(one.parents) ? one.parents.map(text) : [] }))
    },
    events: (repo, number, label): readonly PullEvent[] | null => {
      const found = linesOf(run, `repos/${repo}/issues/${number}/events?per_page=100`, '.[] | select(.event == "labeled" or .event == "head_ref_force_pushed") | {event: .event, label: (.label.name // ""), at: .created_at, actor: (.actor.login // "")} | @json')
      if (found === null) return null
      return found.flatMap((one): PullEvent[] => {
        const kind = one.event === 'head_ref_force_pushed' ? 'force' : text(one.label).toLowerCase() === label.toLowerCase() ? 'label' : null
        return kind === null || !TIME.test(text(one.at)) ? [] : [{ kind, at: text(one.at), actor: text(one.actor) }]
      })
    },
    comments: (repo, number): readonly PullComment[] | null => {
      const found = linesOf(run, `repos/${repo}/issues/${number}/comments?per_page=100`, '.[] | {author: (.user.login // ""), at: .created_at, body: (.body // "")} | @json')
      return found === null ? null : found.map((one) => ({ author: text(one.author), at: text(one.at), body: text(one.body) }))
    },
    isOnBranch: (repo, branch, sha) => {
      if (!BRANCH.test(branch) || !/^[0-9a-f]{40}$/.test(sha)) return null
      try {
        // Compared from the branch to the commit: the commit is behind the branch (or is its tip) exactly when the branch already has it.
        const status = run(['api', `repos/${repo}/compare/${branch}...${sha}`, '--jq', '.status']).trim()
        return status === 'behind' || status === 'identical' ? true : status === 'ahead' || status === 'diverged' ? false : null
      } catch {
        return null
      }
    },
    issueBody: (repo, issue) => {
      try {
        return text((JSON.parse(run(['api', `repos/${repo}/issues/${issue}`])) as { body?: unknown }).body)
      } catch {
        return null
      }
    },
  }
}
