import type { Config } from '../../config.ts'
import type { IssueRef, TicketMaker } from '../../ports/index.ts'
import type { GhRun } from './gh.ts'
import { addIssueToBoard, setPriorityOf } from './team-writer.ts'

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
/** Pages of 100 issues read looking for a mark: a repository that changed more than this since `since` is not read to the end, and the look says so rather than answer "none". */
const MOST_PAGES = 20

type Listed = { readonly number?: unknown; readonly body?: unknown; readonly pull_request?: unknown }

function checked(repo: string, number: number): void {
  if (!REPO.test(repo) || !Number.isInteger(number) || number < 1) throw new Error(`not an issue: ${repo}#${number}`)
}

const parse = (out: string): unknown => JSON.parse(out === '' ? 'null' : out)

/** The issue made, from the answer of the API that made it. */
function issueOf(repo: string, out: string): IssueRef {
  const number = (parse(out) as { number?: unknown } | null)?.number
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) throw new Error(`could not read the number of the new issue of ${repo}`)
  return { repo, number }
}

/**
 * The issues of a repository, made with the REST API: the listing (not the search, which indexes a new issue some time after it is made) is what looks for a mark,
 * since a retry can come seconds after the first call. The board is the record of what was made.
 */
export function githubTicketMaker(config: Config, run: GhRun): TicketMaker {
  const parentOf = (child: IssueRef): number | null => {
    try {
      const number = (parse(run(['api', `repos/${child.repo}/issues/${child.number}/parent`])) as { number?: unknown } | null)?.number
      return typeof number === 'number' ? number : null
    } catch {
      // An issue with no parent is a 404.
      return null
    }
  }
  return {
    findMarked: (repo, mark, since) => {
      if (!REPO.test(repo)) throw new Error(`not a repository: ${repo}`)
      for (let page = 1; page <= MOST_PAGES; page += 1) {
        const listed = parse(run(['api', `repos/${repo}/issues?state=all&sort=created&direction=desc&per_page=100&page=${page}&since=${since.toISOString()}`]))
        if (!Array.isArray(listed)) throw new Error(`the issues of ${repo} could not be listed`)
        const hit = (listed as Listed[]).find((one) => one.pull_request === undefined && typeof one.body === 'string' && one.body.includes(mark) && typeof one.number === 'number')
        if (hit !== undefined) return { repo, number: hit.number as number }
        if (listed.length < 100) return null
      }
      throw new Error(`the issues of ${repo} since ${since.toISOString()} are too many to read for the mark`)
    },
    createIssue: (repo, title, body) => {
      if (!REPO.test(repo)) throw new Error(`not a repository: ${repo}`)
      return issueOf(repo, run(['api', `repos/${repo}/issues`, '-X', 'POST', '-f', `title=${title}`, '-f', `body=${body}`]))
    },
    place: (issue, placement) => {
      checked(issue.repo, issue.number)
      const itemId = addIssueToBoard(run, config, issue.repo, issue.number)
      if (placement.priority !== undefined) setPriorityOf(run, config, itemId, placement.priority)
      const { parent } = placement
      if (parent === undefined) return
      checked(parent.repo, parent.number)
      if (parentOf(issue) === parent.number) return
      const child = (parse(run(['api', `repos/${issue.repo}/issues/${issue.number}`])) as { id?: unknown } | null)?.id
      if (typeof child !== 'number') throw new Error(`cannot read ${issue.repo}#${issue.number}`)
      run(['api', `repos/${parent.repo}/issues/${parent.number}/sub_issues`, '-X', 'POST', '-F', `sub_issue_id=${child}`])
    },
  }
}
