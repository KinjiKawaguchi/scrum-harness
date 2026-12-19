import type { GatedPull, ReaderGate } from '../../ports/reader-gate.ts'
import type { GhRun } from './gh.ts'

type RawCheck = { readonly name?: unknown; readonly status?: unknown; readonly conclusion?: unknown; readonly completedAt?: unknown }
type RawPull = {
  readonly number?: unknown
  readonly title?: unknown
  readonly url?: unknown
  readonly isDraft?: unknown
  readonly headRefOid?: unknown
  readonly statusCheckRollup?: readonly RawCheck[] | null
  readonly closingIssuesReferences?: readonly { readonly number?: unknown }[] | null
  readonly comments?: readonly { readonly body?: unknown }[] | null
}

const GOOD = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])
const ESCAPE = /[.*+?^${}()|[\]\\]/g

/** The result of the check named `name` at the head, with when it finished. A check that is not there is `none`. */
function checkOf(rollup: RawPull['statusCheckRollup'], name: string): Pick<GatedPull, 'check' | 'greenAt'> {
  const found = (rollup ?? []).find((one) => one.name === name)
  if (found === undefined) return { check: 'none', greenAt: null }
  if (found.status !== 'COMPLETED') return { check: 'pending', greenAt: null }
  const isGood = typeof found.conclusion === 'string' && GOOD.has(found.conclusion)
  return { check: isGood ? 'success' : 'failure', greenAt: isGood && typeof found.completedAt === 'string' ? found.completedAt : null }
}

/** Whether a comment starts with the reader's PASS line for this head: `PASS (<reader>) at <sha>`, the sha whole or as an abbreviation of at least 7 characters. */
export function isPassFor(body: string, reader: string, headSha: string): boolean {
  const found = new RegExp(`^PASS \\(${reader.replace(ESCAPE, '\\$&')}\\) at ([0-9a-f]{7,64})\\b`).exec(body.trimStart())
  return found !== null && headSha.startsWith(found[1] as string)
}

/** Whether an issue's body holds a line that names the reader and says PASS: the issue requires the reader's PASS before a merge. */
export function requiresReader(body: string, reader: string): boolean {
  return body.split('\n').some((line) => line.includes(reader) && line.includes('PASS'))
}

/** The open pull requests of a repository, and where each stands with the reader gate, through `gh`. Reading fails to null. */
export function githubReaderGate(run: GhRun): ReaderGate {
  return {
    read: (repo, reader, check) => {
      try {
        const listed = JSON.parse(run(['pr', 'list', '-R', repo, '--state', 'open', '--limit', '100', '--json', 'number,title,url,isDraft,headRefOid,statusCheckRollup,closingIssuesReferences,comments'])) as readonly RawPull[]
        const needs = new Map<number, boolean>()
        const issueNeeds = (number: number): boolean => {
          const known = needs.get(number)
          if (known !== undefined) return known
          const body = (JSON.parse(run(['issue', 'view', String(number), '-R', repo, '--json', 'body'])) as { body?: unknown }).body
          const answer = typeof body === 'string' && requiresReader(body, reader)
          needs.set(number, answer)
          return answer
        }
        return listed.flatMap((pull): readonly GatedPull[] => {
          if (typeof pull.number !== 'number' || typeof pull.headRefOid !== 'string') return []
          const headSha = pull.headRefOid
          const issues = (pull.closingIssuesReferences ?? []).flatMap((one) => (typeof one.number === 'number' ? [one.number] : []))
          return [
            {
              number: pull.number,
              title: typeof pull.title === 'string' ? pull.title : '',
              url: typeof pull.url === 'string' ? pull.url : '',
              headSha,
              isDraft: pull.isDraft === true,
              ...checkOf(pull.statusCheckRollup, check),
              needsReader: issues.some(issueNeeds),
              hasPass: (pull.comments ?? []).some((comment) => typeof comment.body === 'string' && isPassFor(comment.body, reader, headSha)),
            },
          ]
        })
      } catch {
        return null
      }
    },
  }
}
