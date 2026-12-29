import type { CheckAt, OpenPull, ReaderGate } from '../../ports/reader-gate.ts'
import type { GhRun } from './gh.ts'

type RawPull = { readonly number?: unknown; readonly title?: unknown; readonly html_url?: unknown; readonly draft?: unknown; readonly body?: unknown; readonly labels?: unknown; readonly head?: { readonly sha?: unknown }; readonly user?: { readonly login?: unknown } | null }
type RawRun = { readonly status?: unknown; readonly conclusion?: unknown; readonly completed_at?: unknown }

const GOOD = new Set(['success', 'neutral', 'skipped'])
const ESCAPE = /[.*+?^${}()|[\]\\]/g
const names = (readers: readonly string[]): string => readers.map((one) => one.replace(ESCAPE, '\\$&')).join('|')

/** The names of the labels of a pull request as the code host lists them (`[{ name }]`). */
const labelNames = (labels: unknown): readonly string[] => (Array.isArray(labels) ? labels.flatMap((one) => (typeof (one as { name?: unknown } | null)?.name === 'string' ? [(one as { name: string }).name] : [])) : [])

/** The issues a pull request says it closes, by the words the code host acts on: `Closes #12`, `fixes #3`, `resolved #4`. */
export function closesOf(body: unknown): readonly number[] {
  if (typeof body !== 'string') return []
  return [...new Set([...body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)/gi)].map((found) => Number(found[1])))]
}

/** Whether a comment starts with a reader's PASS line for this head: `PASS (<reader>) at <sha>`, the sha whole or as an abbreviation of at least 7 characters. */
export function isPassFor(body: string, readers: readonly string[], headSha: string): boolean {
  if (readers.length === 0) return false
  const found = new RegExp(`^PASS \\((?:${names(readers)})\\) at ([0-9a-f]{7,64})\\b`).exec(body.trimStart())
  return found !== null && headSha.startsWith(found[1] as string)
}

/** Whether an issue's body holds a line that names a reader and says PASS: the issue requires a reader's PASS before a merge. */
export function requiresReader(body: string, readers: readonly string[]): boolean {
  return body.split('\n').some((line) => line.includes('PASS') && readers.some((reader) => line.includes(reader)))
}

function checkOf(raw: RawRun | undefined): CheckAt {
  if (raw === undefined) return { result: 'none', finishedAt: null }
  if (raw.status !== 'completed') return { result: 'pending', finishedAt: null }
  const isGood = typeof raw.conclusion === 'string' && GOOD.has(raw.conclusion)
  return { result: isGood ? 'success' : 'failure', finishedAt: isGood && typeof raw.completed_at === 'string' ? raw.completed_at : null }
}

/** The pull requests of a repository and where each stands with the reader gate, through `gh api` (the REST interface: it does not spend GraphQL points). Each read fails to null. */
export function githubReaderGate(run: GhRun): ReaderGate {
  const read = <T>(args: readonly string[], use: (value: unknown) => T): T | null => {
    try {
      return use(JSON.parse(run(args)))
    } catch {
      return null
    }
  }
  return {
    openPulls: (repo) => openPullsOf(run, repo),
    checkAt: (repo, sha, check) => read(['api', `repos/${repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(check)}`], (value) => checkOf((value as { check_runs?: readonly RawRun[] }).check_runs?.[0])),
    issueNeedsReader: (repo, issue, readers) => read(['api', `repos/${repo}/issues/${issue}`], (value) => requiresReader(String((value as { body?: unknown }).body ?? ''), readers)),
    hasPass: (repo, pull, readers, headSha) => anyComment(run, repo, pull, (body) => isPassFor(body, readers, headSha)),
    hasLine: (repo, pull, line) => anyComment(run, repo, pull, (body) => body.split(/\r?\n/)[0] === line),
  }
}

/** The fields of an open pull request that are used, one JSON line each, so that every page is read and a line is not cut by the page boundaries. */
const PULL_FIELDS = '.[] | {number: .number, title: .title, html_url: .html_url, draft: .draft, body: .body, labels: .labels, head: {sha: .head.sha}, user: {login: .user.login}} | @json'

/** Every open pull request of a repository, all pages; null when a read fails or when an entry has no number or no head sha, since a list that leaves one out is not the list. */
function openPullsOf(run: GhRun, repo: string): readonly OpenPull[] | null {
  try {
    const out = run(['api', `repos/${repo}/pulls?state=open&per_page=100`, '--paginate', '--jq', PULL_FIELDS])
    const pulls: OpenPull[] = []
    for (const line of out.split('\n').filter((one) => one.trim() !== '')) {
      const pull = JSON.parse(line) as RawPull
      if (typeof pull.number !== 'number' || typeof pull.head?.sha !== 'string') return null
      pulls.push({ number: pull.number, title: typeof pull.title === 'string' ? pull.title : '', url: typeof pull.html_url === 'string' ? pull.html_url : '', headSha: pull.head.sha, isDraft: pull.draft === true, labels: labelNames(pull.labels), closes: closesOf(pull.body), ...(typeof pull.user?.login === 'string' ? { author: pull.user.login } : {}) })
    }
    return pulls
  } catch {
    return null
  }
}

/** Whether `matches` takes a comment of the pull request; null when the read fails. The comments are read one body to a line by `--jq`, and each body is a JSON string, so that a body with newlines is still one line. */
function anyComment(run: GhRun, repo: string, pull: number, matches: (body: string) => boolean): boolean | null {
  try {
    const text = run(['api', `repos/${repo}/issues/${pull}/comments?per_page=100`, '--paginate', '--jq', '.[].body | @json'])
    return text.split('\n').filter((line) => line.trim() !== '').some((line) => matches(JSON.parse(line) as string))
  } catch {
    return null
  }
}
