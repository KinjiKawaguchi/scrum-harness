import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import type { OpenPull } from '../ports/reader-gate.ts'
import { readJson, writeJson } from '../store.ts'
import type { ReaderGateConfig } from './config.ts'
import { fixMainPulls, readHandoff, type FixPull, type HandoffRead, type MisorderedPull, type ReadyPull } from './ready.ts'

/** A pull request that is green, closes an issue that needs a reader's PASS, and has none for its head: the head, and since when it has waited. */
export type WaitingPull = { readonly head: string; readonly since: string; readonly title: string; readonly url: string }

/** What an issue's body said of needing a reader's PASS, and when it was read. */
export type IssueNeed = { readonly needs: boolean; readonly at: string }

/** What the last read found: when it was, per repository the waiting pull requests by number, and the issues read (so that a body is not read again each time). */
export type ReaderRecord = {
  readonly at: string
  readonly repos: Readonly<Record<string, Readonly<Record<string, WaitingPull>>>>
  readonly issues?: Readonly<Record<string, Readonly<Record<string, IssueNeed>>>>
  /** Per repository the pull requests that carry the handoff label and pass the check for a lead train, by number (M-MERGE-READY-STUCK). Absent in a record of an earlier read. */
  readonly ready?: Readonly<Record<string, Readonly<Record<string, ReadyPull>>>>
  /** Per repository the open pull requests that carry the fix-main label, by number (named by M-MAIN-RED as the fix on its way). Absent in a record of an earlier read. */
  readonly fixMain?: Readonly<Record<string, Readonly<Record<string, FixPull>>>>
  /** Per repository the pull requests that carry the handoff label and whose go does not stand for the order of the go, the label and the head, by number (M-MERGE-READY-ORDER). Absent in a record of an earlier read. */
  readonly misordered?: Readonly<Record<string, Readonly<Record<string, MisorderedPull>>>>
}

/** How long what an issue's body said is used before it is read again, in milliseconds. */
export const ISSUE_USE_MS = 6 * 3_600_000

export const readReaderRecord = (path: string): ReaderRecord | null => readJson<ReaderRecord | null>(path, null)

const minutesBetween = (from: string, now: Date): number => (now.getTime() - Date.parse(from)) / 60_000

/** Whether the last read is recent enough to be used as it is. */
export const isFresh = (record: ReaderRecord | null, gate: ReaderGateConfig, now: Date): boolean => record !== null && minutesBetween(record.at, now) >= 0 && minutesBetween(record.at, now) < gate.everyMinutes

type RepoRead = { readonly waiting: Readonly<Record<string, WaitingPull>>; readonly issues: Readonly<Record<string, IssueNeed>>; /** Null when a read of the pull requests with the handoff label could not be answered */ readonly handoff: HandoffRead | null; readonly fixMain: Readonly<Record<string, FixPull>> }

/** The reads of one repository, or null when one of them could not be answered. A pull request counts from when its check finished, and a new head starts again. */
function readRepo(repo: string, gate: ReaderGateConfig, config: Config, ports: Ports, before: ReaderRecord | null, now: Date): RepoRead | null {
  const pulls = ports.readerGate.openPulls(repo)
  if (pulls === null) return null
  const issues: Record<string, IssueNeed> = {}
  const waiting: Record<string, WaitingPull> = {}
  const needs = (issue: number): boolean | null => {
    const key = String(issue)
    const known = before?.issues?.[repo]?.[key]
    if (known !== undefined && now.getTime() - Date.parse(known.at) < ISSUE_USE_MS) {
      issues[key] = known
      return known.needs
    }
    const found = ports.readerGate.issueNeedsReader(repo, issue, gate.readers)
    if (found !== null) issues[key] = { needs: found, at: now.toISOString() }
    return found
  }
  for (const pull of pulls.filter((one) => !one.isDraft)) {
    const result = waitsFor(pull, repo, gate, ports, needs)
    if (result === null) return null
    if (result === false) continue
    const known = before?.repos[repo]?.[String(pull.number)]
    const since = known?.head === pull.headSha ? known.since : (result.finishedAt ?? now.toISOString())
    waiting[String(pull.number)] = { head: pull.headSha, since, title: pull.title, url: pull.url }
  }
  return { waiting, issues, handoff: readHandoff(pulls, repo, config, ports), fixMain: fixMainPulls(pulls) }
}

/** Whether the pull request is waited for (with when its check finished), not (false), or could not be told (null). */
function waitsFor(pull: OpenPull, repo: string, gate: ReaderGateConfig, ports: Ports, needs: (issue: number) => boolean | null): { readonly finishedAt: string | null } | false | null {
  const check = ports.readerGate.checkAt(repo, pull.headSha, gate.check)
  if (check === null) return null
  if (check.result !== 'success') return false
  const answers = pull.closes.map(needs)
  if (answers.includes(null)) return null
  if (!answers.includes(true)) return false
  const hasPass = ports.readerGate.hasPass(repo, pull.number, gate.readers, pull.headSha)
  if (hasPass === null) return null
  return hasPass ? false : { finishedAt: check.finishedAt }
}

/**
 * Reads the repositories the gate covers and keeps what waits, at most once in `everyMinutes`: between two reads the record of the last one is used. A repository that
 * cannot be read keeps what it had, and the next refresh tries again. Returns why one could not be read, or null when every one could (or the gate is off or was read lately).
 */
export function refreshReaderGate(config: Config, ports: Ports, path: string, now: Date): string | null {
  const gate = config.readerGate
  if (gate === undefined) return null
  const before = readReaderRecord(path)
  if (isFresh(before, gate, now)) return null
  const unread: string[] = []
  const reads = gate.repos.map((repo) => {
    const found = readRepo(repo, gate, config, ports, before, now)
    if (found === null || found.handoff === null) unread.push(repo)
    return [repo, found] as const
  })
  const repos = Object.fromEntries(reads.map(([repo, found]) => [repo, found === null ? (before?.repos[repo] ?? {}) : found.waiting]))
  const issues = Object.fromEntries(reads.map(([repo, found]) => [repo, found === null ? (before?.issues?.[repo] ?? {}) : found.issues]))
  const ready = Object.fromEntries(reads.map(([repo, found]) => [repo, found?.handoff?.ready ?? before?.ready?.[repo] ?? {}]))
  const fixMain = Object.fromEntries(reads.flatMap(([repo, found]) => {
    const known = found?.fixMain ?? before?.fixMain?.[repo]
    return known === undefined ? [] : [[repo, known] as const]
  }))
  const misordered = Object.fromEntries(reads.map(([repo, found]) => [repo, found?.handoff?.misordered ?? before?.misordered?.[repo] ?? {}]))
  // The time of the read moves only when every repository was read, so that one that could not be read is tried again at the next refresh.
  writeJson(path, { at: unread.length === 0 ? now.toISOString() : (before?.at ?? new Date(0).toISOString()), repos, issues, ready, misordered, fixMain } satisfies ReaderRecord)
  return unread.length === 0 ? null : `the pull requests of ${unread.join(', ')} could not be read for the reader gate`
}
