import type { MainChecks } from '../ports/index.ts'
import type { MainWatchConfig } from './config.ts'
import type { MainState } from './record.ts'

/** How many run numbers a repository's record keeps: more than a main branch has in flight, so that an old one is never run again by mistake. */
const MOST_REMEMBERED = 20

/** The workflow runs that failed at a step that only fetches what the job needs, and have not been run again. */
export function runsToRerun(state: MainState, watch: MainWatchConfig): readonly number[] {
  const done = new Set(state.rerun ?? [])
  const runs = state.failing.flatMap((one) => (one.runId !== null && one.failedStep !== null && (watch.installSteps ?? []).includes(one.failedStep) && !done.has(one.runId) ? [one.runId] : []))
  return [...new Set(runs)]
}

/**
 * Runs the failed jobs of each run in `runsToRerun` again, once, and remembers the runs the code host took. A failing install is the one red that says nothing about
 * the code, and nobody sees it until a person looks. A run the code host refused is tried again at the next read.
 */
export function rerunInstallFailures(state: MainState, watch: MainWatchConfig, repo: string, checks: MainChecks): MainState {
  const taken = runsToRerun(state, watch).filter((runId) => checks.rerunFailed(repo, runId))
  return taken.length === 0 ? state : { ...state, rerun: [...(state.rerun ?? []), ...taken].slice(-MOST_REMEMBERED) }
}
