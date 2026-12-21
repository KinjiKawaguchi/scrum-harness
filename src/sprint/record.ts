import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import { withAssignee } from '../compat.ts'
import { appendLine, readText, type Paths } from '../store.ts'
import { assessItem, type Assessment } from './assess.ts'
import { latestCheckpoint } from './checkpoints.ts'
import { pointsSpread, type PointsSpread } from './spread.ts'
import type { CountingHistory } from './counting-history.ts'

export type CheckpointItem = Assessment & {
  readonly reason: string | null
  readonly assignee: string | null
  /** The minutes the item's ticket session had been busy at the checkpoint (`busyMinutesByLabel`); absent when it has no such session or the record was written without it */
  readonly busyMinutes?: number
}

/** The checkpoint record. It keeps, per In Progress issue at that moment, the estimate and the effort. */
export type CheckpointRecord = {
  readonly scheduledFor: string
  readonly recordedAt: string
  /** The time of the board copy used for the record. If the re-fetch failed, it may be older than the checkpoint */
  readonly snapshotAt?: string
  readonly items: readonly CheckpointItem[]
  /** How many of the In Progress items that have points were given each value (`pointsSpread`): a value that most of them were given shows an estimate that was not made from the work. Absent in records written without it */
  readonly spread?: PointsSpread
}

/** Open In Progress issues (excluding excluded authors). */
export function doingIssues(snapshot: Snapshot, config: Config) {
  return snapshot.items.filter(
    (item) =>
      item.kind === 'issue' &&
      item.state === 'OPEN' &&
      item.status === config.statuses.doing &&
      !config.excludeAuthors.includes(item.author ?? ''),
  )
}

export function buildRecord(
  snapshot: Snapshot,
  history: CountingHistory,
  config: Config,
  scheduledFor: Date,
  now: Date,
  busy: ReadonlyMap<string, number> = new Map(),
): CheckpointRecord {
  const items = doingIssues(snapshot, config).map((item) => {
    const assessment = assessItem(item, history, config, now)
    const minutes = busy.get(assessment.label)
    return { ...assessment, reason: item.reason, assignee: item.assignee, ...(minutes === undefined ? {} : { busyMinutes: minutes }) }
  })
  return { scheduledFor: scheduledFor.toISOString(), recordedAt: now.toISOString(), snapshotAt: snapshot.fetchedAt, items, spread: pointsSpread(items) }
}

/** The last checkpoint at or before now that has not yet been recorded. null if already recorded. */
export function dueCheckpoint(records: readonly CheckpointRecord[], config: Config, now: Date): Date | null {
  if (config.sprint === undefined) return null
  const latest = latestCheckpoint(now, config.sprint)
  return records.some((record) => record.scheduledFor === latest.toISOString()) ? null : latest
}

export function loadRecords(p: Paths): readonly CheckpointRecord[] {
  return readText(p.checkpoints)
    .split('\n')
    .filter((line) => line !== '')
    .flatMap((line): readonly CheckpointRecord[] => {
      try {
        const record = JSON.parse(line) as CheckpointRecord
        return [{ ...record, items: record.items.map(withAssignee) }]
      } catch {
        return []
      }
    })
}

export function appendRecord(p: Paths, record: CheckpointRecord): void {
  appendLine(p.checkpoints, JSON.stringify(record))
}
