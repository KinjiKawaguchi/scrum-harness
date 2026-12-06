import type { ParentRead, TicketTree } from '../../ports/index.ts'
import type { GhRun } from './gh.ts'

/** The nesting of tickets through the tracker's sub-issues REST endpoint. Reading fails to null; nothing is written. */
export function githubTicketTree(run: GhRun): TicketTree {
  return {
    parentOf: (repo, number): ParentRead | 'none' | null => {
      try {
        const [url = '', parent = ''] = run(['api', `repos/${repo}/issues/${number}/parent`, '--jq', '[.repository_url, .number] | @tsv']).trim().split('\t')
        const found = /\/repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(url)
        return found?.[1] !== undefined && /^[1-9][0-9]{0,8}$/.test(parent) ? { repo: found[1], number: Number(parent) } : null
      } catch (error) {
        // The tracker answers a ticket with no parent with 404 and this sentence; any other failure is a read that did not work.
        return /No parent issue found/.test(`${(error as { stderr?: unknown }).stderr ?? ''}${(error as Error).message}`) ? 'none' : null
      }
    },
  }
}
