import { alertsOf } from '../alerts/config.ts'
import type { Config } from '../config.ts'
import type { MainRead, Ports } from '../ports/index.ts'
import { writeJson } from '../store.ts'
import type { MainWatchConfig } from './config.ts'
import { readMainRecord, type MainRecord, type MainState } from './record.ts'
import { rerunInstallFailures } from './rerun.ts'

const counts = (watch: MainWatchConfig, name: string): boolean => watch.requiredChecks.length === 0 || watch.requiredChecks.includes(name)

/**
 * The state of one repository's main from what the code host says. A failing check that counts makes it red, since the earliest of the failing checks' own finish
 * times, or since this refresh when none is known; a red main stays red, with its first time, until a read finds every check that counts green. Checks that are still
 * running do not end it: a new commit whose checks have not finished says nothing yet.
 */
export function mainStateOf(read: MainRead, watch: MainWatchConfig, before: MainState | undefined, now: Date): MainState {
  const relevant = read.checks.filter((check) => counts(watch, check.name))
  const failing = relevant.filter((check) => check.result === 'failure')
  const wasRed = before?.redSince != null
  const rerun = before?.rerun === undefined || before.redSince === null ? {} : { rerun: before.rerun }
  if (failing.length === 0) {
    const isRunning = relevant.some((check) => check.result === 'pending')
    return wasRed && isRunning ? { ...before, sha: read.sha } : { sha: read.sha, redSince: null, failing: [] }
  }
  const finished = failing.flatMap((check) => (check.completedAt === null ? [] : [check.completedAt])).sort()[0]
  const redSince = wasRed ? before.redSince : (finished ?? now.toISOString())
  return { sha: read.sha, redSince, failing: failing.map(({ name, failedStep, url, runId }) => ({ name, failedStep, url, runId })), ...rerun }
}

/**
 * Reads the main branch of each watched repository and keeps what it found. A repository that cannot be read keeps what it had. Returns why one could not be read,
 * or null when every one could (or when nothing is watched).
 */
export function refreshMainWatch(config: Config, ports: Ports, path: string, now: Date): string | null {
  const watch = alertsOf(config).mainWatch
  if (watch === undefined || !alertsOf(config).enabled) return null
  const before = readMainRecord(path)
  const unread: string[] = []
  const entries = watch.repos.flatMap((repo) => {
    const read = ports.mainChecks.read(repo)
    if (read === null) {
      unread.push(repo)
      const kept = before?.repos[repo]
      return kept === undefined ? [] : [[repo, kept] as const]
    }
    return [[repo, rerunInstallFailures(mainStateOf(read, watch, before?.repos[repo], now), watch, repo, ports.mainChecks)] as const]
  })
  writeJson(path, { at: now.toISOString(), repos: Object.fromEntries(entries) } satisfies MainRecord)
  return unread.length === 0 ? null : `the main branch of ${unread.join(', ')} could not be read`
}
