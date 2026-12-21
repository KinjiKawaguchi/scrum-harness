import type { PassCheckSource, PullComment, PullCommit, PullEvent } from '../../ports/pass-check.ts'
import type { GhRun } from './gh.ts'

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
        if (typeof sha !== 'string' || (raw.state !== 'open' && raw.state !== 'closed')) return null
        const labels = Array.isArray(raw.labels) ? raw.labels.map((one) => text((one as { name?: unknown } | null)?.name)).filter((name) => name !== '') : []
        const headRepo = text(head?.repo?.full_name).toLowerCase()
        return { state: raw.merged === true ? 'merged' : raw.state, isDraft: raw.draft === true, isSameRepo: headRepo !== '' && headRepo === text(base?.repo?.full_name).toLowerCase(), headSha: sha, labels, body: text(raw.body) }
      } catch {
        return null
      }
    },
    commits: (repo, number): readonly PullCommit[] | null => {
      const found = linesOf(run, `repos/${repo}/pulls/${number}/commits?per_page=100`, '.[] | {sha: .sha, parents: (.parents | length)} | @json')
      return found === null ? null : found.map((one) => ({ sha: text(one.sha), parents: typeof one.parents === 'number' ? one.parents : 2 }))
    },
    events: (repo, number, label): readonly PullEvent[] | null => {
      const found = linesOf(run, `repos/${repo}/issues/${number}/events?per_page=100`, '.[] | select(.event == "labeled" or .event == "head_ref_force_pushed") | {event: .event, label: (.label.name // ""), at: .created_at, actor: (.actor.login // "")} | @json')
      if (found === null) return null
      return found.flatMap((one): PullEvent[] => {
        const kind = one.event === 'head_ref_force_pushed' ? 'force' : one.label === label ? 'label' : null
        return kind === null || !TIME.test(text(one.at)) ? [] : [{ kind, at: text(one.at), actor: text(one.actor) }]
      })
    },
    comments: (repo, number): readonly PullComment[] | null => {
      const found = linesOf(run, `repos/${repo}/issues/${number}/comments?per_page=100`, '.[] | {author: (.user.login // ""), at: .created_at, body: (.body // "")} | @json')
      return found === null ? null : found.map((one) => ({ author: text(one.author), at: text(one.at), body: text(one.body) }))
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
