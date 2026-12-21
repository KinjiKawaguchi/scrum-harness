import type { PassPoster } from '../../ports/pass-post.ts'
import type { GhRun } from './gh.ts'

/** The pull request's state and head, and the posting of a comment, through `gh api` (the REST interface: it does not spend GraphQL points). */
export function githubPassPoster(run: GhRun): PassPoster {
  return {
    pull: (repo, number) => {
      try {
        const raw = JSON.parse(run(['api', `repos/${repo}/pulls/${number}`])) as { state?: unknown; merged?: unknown; head?: { sha?: unknown } }
        const sha = raw.head?.sha
        if (typeof sha !== 'string' || (raw.state !== 'open' && raw.state !== 'closed')) return null
        return { state: raw.merged === true ? 'merged' : raw.state, headSha: sha }
      } catch {
        return null
      }
    },
    // The body is passed with -f so that a body starting with @ is not read as a file.
    post: (repo, number, body) => void run(['api', '-X', 'POST', `repos/${repo}/issues/${number}/comments`, '-f', `body=${body}`]),
  }
}
