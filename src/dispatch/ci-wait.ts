import type { Config } from '../config.ts'
import { shortRepo } from '../config.ts'

/** The reason of a T-IDLE acknowledgement for a member that only watches the checks of its pull request: `Waiting on CI <repository>#<number>` (`#<number>` when the configuration has one repository). */
const CI_REASON = /^Waiting on CI (?:([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?))?#([1-9]\d*)$/

export const isCiReason = (reason: string): boolean => CI_REASON.test(reason)

export type CiWait = { readonly repo: string; readonly number: number }

/** The pull request the reason names, as `<owner>/<name>` of a repository of the configuration, or null when it names none of them (or, bare, there is more than one). */
export function ciWaitOf(reason: string, config: Pick<Config, 'repos'>): CiWait | null {
  const match = CI_REASON.exec(reason)
  if (match === null) return null
  const named = match[1]
  const repos = named === undefined ? (config.repos.length === 1 ? config.repos : []) : config.repos.filter((repo) => (named.includes('/') ? repo.toLowerCase() === named.toLowerCase() : shortRepo(repo).toLowerCase() === named.toLowerCase()))
  const repo = repos.length === 1 ? repos[0] : undefined
  return repo === undefined ? null : { repo, number: Number(match[2]) }
}

/** How a wait on a pull request is written in a record (the reference the checks are read for). */
export const ciWaitKey = (wait: CiWait): string => `${wait.repo}#${wait.number}`

export function parseCiWaitKey(key: string): CiWait | null {
  const match = /^(.+)#(\d+)$/.exec(key)
  return match === null ? null : { repo: match[1] ?? '', number: Number(match[2]) }
}
