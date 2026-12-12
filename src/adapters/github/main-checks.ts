import type { MainCheck, MainChecks, MainRead } from '../../ports/main-checks.ts'
import type { GhRun } from './gh.ts'

type RawRun = { readonly id?: unknown; readonly name?: unknown; readonly status?: unknown; readonly conclusion?: unknown; readonly completed_at?: unknown; readonly html_url?: unknown; readonly details_url?: unknown }
type RawStep = { readonly name?: unknown; readonly conclusion?: unknown }

const GOOD = new Set(['success', 'neutral', 'skipped'])

function resultOf(run: RawRun): MainCheck['result'] {
  if (run.status !== 'completed') return 'pending'
  return typeof run.conclusion === 'string' && GOOD.has(run.conclusion) ? 'success' : 'failure'
}

/** The workflow run a check run belongs to, named by the address of its job (`.../actions/runs/<run>/job/<job>`). */
export function runIdOf(address: unknown): number | null {
  const found = typeof address === 'string' ? /\/actions\/runs\/(\d+)(?:\/|$)/.exec(address) : null
  return found === null ? null : Number(found[1])
}

/** The name of the first step of a job that did not succeed. */
function failedStepOf(run: GhRun, repo: string, jobId: unknown): string | null {
  if (typeof jobId !== 'number') return null
  try {
    const job = JSON.parse(run(['api', `repos/${repo}/actions/jobs/${jobId}`])) as { steps?: readonly RawStep[] }
    const failed = (job.steps ?? []).find((step) => step.conclusion === 'failure')
    return typeof failed?.name === 'string' ? failed.name : null
  } catch {
    return null
  }
}

/** The checks of a repository's main branch through `gh`. Reading fails to null. Running again asks the code host to run the failed jobs of a run again. */
export function githubMainChecks(run: GhRun): MainChecks {
  return {
    read: (repo): MainRead | null => {
      try {
        const branch = run(['repo', 'view', repo, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name']).trim()
        const sha = run(['api', `repos/${repo}/commits/${branch}`, '--jq', '.sha']).trim()
        if (branch === '' || !/^[0-9a-f]{7,64}$/.test(sha)) return null
        const text = run(['api', `repos/${repo}/commits/${sha}/check-runs`, '--paginate', '--jq', '.check_runs[]'])
        const listed = text.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as RawRun)
        const checks = listed.flatMap((one): readonly MainCheck[] => {
          if (typeof one.name !== 'string') return []
          const result = resultOf(one)
          return [{ name: one.name, result, completedAt: typeof one.completed_at === 'string' ? one.completed_at : null, runId: runIdOf(one.details_url ?? one.html_url), failedStep: result === 'failure' ? failedStepOf(run, repo, one.id) : null, url: typeof one.html_url === 'string' ? one.html_url : null }]
        })
        return { branch, sha, checks }
      } catch {
        return null
      }
    },
    rerunFailed: (repo, runId) => {
      try {
        run(['run', 'rerun', String(runId), '-R', repo, '--failed'])
        return true
      } catch {
        return false
      }
    },
  }
}
