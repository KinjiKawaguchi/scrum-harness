import { shortRepo } from '../../config.ts'
import type { OpenPr } from '../../links/extract.ts'
import type { GhRun } from './gh.ts'
import { parseList } from './parse-list.ts'

export function listOpenPrs(run: GhRun, repo: string): readonly OpenPr[] {
  const output = run(['pr', 'list', '-R', repo, '--state', 'open', '--limit', '300', '--json', 'number,title,body,headRefName,author'])
  return parseList(output, (record) =>
    typeof record.number === 'number' && typeof record.title === 'string' && typeof record.headRefName === 'string'
      ? { number: record.number, title: record.title, body: typeof record.body === 'string' ? record.body : '', headRefName: record.headRefName, author: String(record.author?.login ?? '') }
      : null,
  )
}

/** The most check runs read for one head. A head with more is not judged (its checks are left to be read by a person). */
const CHECK_RUNS_PAGE = 100

/**
 * Whether the checks of a pull request have finished, from two REST calls: the pull request (its state and head), then the check runs of the head. A closed pull request
 * is finished. null when either call fails or the answer is not of the shape asked for.
 */
export function checksOfPull(run: GhRun, repo: string, number: number): 'finished' | 'running' | null {
  try {
    const [state, head] = run(['api', `repos/${repo}/pulls/${number}`, '--jq', '.state + " " + .head.sha']).trim().split(' ')
    if (state === 'closed') return 'finished'
    if (state !== 'open' || head === undefined || !/^[0-9a-f]{40}$/.test(head)) return null
    const [total, unfinished] = run(['api', `repos/${repo}/commits/${head}/check-runs?per_page=${CHECK_RUNS_PAGE}`, '--jq', '[.total_count, ([.check_runs[] | select(.status != "completed")] | length)] | @tsv']).trim().split('\t').map(Number)
    if (total === undefined || unfinished === undefined || Number.isNaN(total) || Number.isNaN(unfinished) || total > CHECK_RUNS_PAGE) return null
    return total > 0 && unfinished === 0 ? 'finished' : 'running'
  } catch {
    return null
  }
}

/** The PR body. null if it cannot be fetched. The label has the form "<repository name>#123", and repo is the full name. */
export function fetchPrBody(run: GhRun, prLabel: string, repo: string): string | null {
  const number = prLabel.split('#')[1] ?? ''
  try {
    return run(['pr', 'view', number, '-R', repo, '--json', 'body', '--jq', '.body'])
  } catch {
    return null
  }
}

const REFERENCE = /(?<![\w/.#-])(?:([A-Za-z0-9_.-]+)#|#)(\d+)/g

/** Picks up mentions of issues (#number, repository name#number) from the PR body. */
export function referencedLabels(body: string, repo: string): readonly string[] {
  const labels = [...body.matchAll(REFERENCE)].map((match) => `${match[1] ?? shortRepo(repo)}#${match[2]}`)
  return [...new Set(labels)]
}
