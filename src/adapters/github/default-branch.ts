import type { GhRun } from './gh.ts'

/**
 * The name of a repository's default branch, through the REST API: `gh repo view` would ask GraphQL for it, which spends points of the hour's allowance that
 * every ticket session and every team would spend again on each refresh.
 */
export const defaultBranchOf = (run: GhRun, repo: string): string => run(['api', `repos/${repo}`, '--jq', '.default_branch']).trim()
