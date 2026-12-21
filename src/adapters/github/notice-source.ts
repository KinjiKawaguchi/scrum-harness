import { REPO_NAME, type CommentView, type OpenPullView } from '../../notices/gave-up.ts'
import type { Conditional, NoticeSource } from '../../ports/notices.ts'
import type { GhRun } from './gh.ts'

const PAGE = 100
const COMMENT_PAGES = 5
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/

type Answer = { readonly body: string; readonly etag: string | null; readonly hasNext: boolean }

/** One `gh api` call that sends the tag it is given, answers `unchanged` for a 304 and throws for any other failure. */
function call(run: GhRun, path: string, etag: string | null): Answer | 'unchanged' {
  let output: string
  try {
    output = run(['api', '-i', ...(etag === null ? [] : ['-H', `If-None-Match: ${etag}`]), path])
  } catch (error) {
    const text = `${(error as { stderr?: unknown }).stderr ?? ''}${(error as { message?: unknown }).message ?? ''}`
    if (/HTTP 304/.test(text)) return 'unchanged'
    throw error
  }
  const split = /\r?\n\r?\n/.exec(output)
  if (split === null) throw new Error(`the answer for ${path} has no body`)
  const headers = output.slice(0, split.index).split(/\r?\n/)
  const header = (name: string): string | null => headers.find((line) => line.toLowerCase().startsWith(`${name}:`))?.slice(name.length + 1).trim() ?? null
  return { body: output.slice(split.index + split[0].length), etag: header('etag'), hasNext: /rel="next"/.test(header('link') ?? '') }
}

function listOf(body: string, path: string): readonly Record<string, unknown>[] {
  const value: unknown = JSON.parse(body)
  if (!Array.isArray(value)) throw new Error(`the answer for ${path} is not a list`)
  return value.filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null)
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Whether the head of a pull request is in the repository it is opened against: a fork, or a head repository that was deleted, is not. */
function isSameRepo(record: Record<string, unknown>): boolean {
  const headRepo = text(((record.head as { repo?: { full_name?: unknown } | null } | null)?.repo)?.full_name).toLowerCase()
  const baseRepo = text(((record.base as { repo?: { full_name?: unknown } | null } | null)?.repo)?.full_name).toLowerCase()
  return headRepo !== '' && headRepo === baseRepo
}

function pullOf(repo: string, record: Record<string, unknown>): OpenPullView | null {
  const head = (record.head as { sha?: unknown } | null)?.sha
  const labels = Array.isArray(record.labels) ? record.labels.map((label) => text((label as { name?: unknown } | null)?.name)).filter((name) => name !== '') : []
  return typeof record.number === 'number' && typeof head === 'string' ? { repo, number: record.number, body: text(record.body), labels, headSha: head, isSameRepo: isSameRepo(record) } : null
}

function commentOf(repo: string, record: Record<string, unknown>): CommentView | null {
  const number = /\/issues\/(\d+)$/.exec(text(record.issue_url))?.[1]
  const author = text((record.user as { login?: unknown } | null)?.login)
  const authorId = (record.user as { id?: unknown } | null)?.id
  const authorType = text((record.user as { type?: unknown } | null)?.type)
  return typeof record.id === 'number' && typeof authorId === 'number' && number !== undefined && author !== '' && TIME.test(text(record.created_at))
    ? { id: record.id, repo, number: Number(number), author, authorId, ...(authorType === '' ? {} : { authorType }), body: text(record.body), createdAt: text(record.created_at) }
    : null
}

const isNotNull = <T>(value: T | null): value is T => value !== null

/** The notices' reads over the GitHub REST API. */
export function githubNoticeSource(run: GhRun): NoticeSource {
  return {
    openPulls(repo, etag): Conditional<readonly OpenPullView[]> {
      if (!REPO_NAME.test(repo)) throw new Error(`not a repository name: ${repo}`)
      const path = `repos/${repo}/pulls?state=open&per_page=${PAGE}`
      const answer = call(run, path, etag)
      if (answer === 'unchanged') return answer
      if (answer.hasNext) throw new Error(`${repo} has more than ${PAGE} open pull requests`)
      return { value: listOf(answer.body, path).map((record) => pullOf(repo, record)).filter(isNotNull), etag: answer.etag }
    },
    commentsSince(repo, since, etag): Conditional<readonly CommentView[]> {
      if (!REPO_NAME.test(repo)) throw new Error(`not a repository name: ${repo}`)
      if (!TIME.test(since)) throw new Error(`not a time: ${since}`)
      const path = (page: number): string => `repos/${repo}/issues/comments?since=${since}&sort=created&direction=desc&per_page=${PAGE}&page=${page}`
      const first = call(run, path(1), etag)
      if (first === 'unchanged') return first
      const records = [...listOf(first.body, path(1))]
      for (let page = 2, more = first.hasNext; more; page++) {
        if (page > COMMENT_PAGES) throw new Error(`${repo} has more than ${COMMENT_PAGES * PAGE} comments since ${since}`)
        const next = call(run, path(page), null)
        if (next === 'unchanged') throw new Error(`a page of comments of ${repo} answered 304 without a tag`)
        records.push(...listOf(next.body, path(page)))
        more = next.hasNext
      }
      return { value: records.map((record) => commentOf(repo, record)).filter(isNotNull), etag: first.etag }
    },
  }
}
