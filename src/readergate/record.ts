import type { Config } from '../config.ts'
import type { GatedPull } from '../ports/reader-gate.ts'
import type { Ports } from '../ports/index.ts'
import { readJson, writeJson } from '../store.ts'

/** A pull request that is green, closes an issue that needs the reader's PASS, and has none for its head: the head, and since when it has waited. */
export type WaitingPull = { readonly head: string; readonly since: string; readonly title: string; readonly url: string }

/** What the last refresh found: per repository, the waiting pull requests by number. */
export type ReaderRecord = { readonly at: string; readonly repos: Readonly<Record<string, Readonly<Record<string, WaitingPull>>>> }

/** Whether the reader is being waited for: open, not a draft, the required check green, an issue that needs the reader, and no PASS for the head. */
export const isWaiting = (pull: GatedPull): boolean => !pull.isDraft && pull.check === 'success' && pull.needsReader && !pull.hasPass

export const readReaderRecord = (path: string): ReaderRecord | null => readJson<ReaderRecord | null>(path, null)

/**
 * The pull requests of a repository that wait for the reader, with since when: the first refresh that saw this head waiting counts from when its check finished (or
 * from that refresh when it is not known); a new head starts again. A repository that cannot be read keeps what it had.
 */
export function waitingOf(pulls: readonly GatedPull[], before: Readonly<Record<string, WaitingPull>> | undefined, now: Date): Readonly<Record<string, WaitingPull>> {
  return Object.fromEntries(
    pulls.filter(isWaiting).map((pull) => {
      const known = before?.[String(pull.number)]
      const since = known?.head === pull.headSha ? known.since : (pull.greenAt ?? now.toISOString())
      return [String(pull.number), { head: pull.headSha, since, title: pull.title, url: pull.url }]
    }),
  )
}

/** Reads the repositories the gate covers and keeps what waits. Returns why one could not be read, or null when every one could (or the gate is off). */
export function refreshReaderGate(config: Config, ports: Ports, path: string, now: Date): string | null {
  const gate = config.readerGate
  if (gate === undefined) return null
  const before = readReaderRecord(path)
  const unread: string[] = []
  const entries = gate.repos.map((repo) => {
    const pulls = ports.readerGate.read(repo, gate.reader, gate.check)
    if (pulls === null) {
      unread.push(repo)
      return [repo, before?.repos[repo] ?? {}] as const
    }
    return [repo, waitingOf(pulls, before?.repos[repo], now)] as const
  })
  writeJson(path, { at: now.toISOString(), repos: Object.fromEntries(entries) } satisfies ReaderRecord)
  return unread.length === 0 ? null : `the pull requests of ${unread.join(', ')} could not be read for the reader gate`
}
