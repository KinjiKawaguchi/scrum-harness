import { loadConfig, type Config } from '../config.ts'
import type { BoardSource } from '../ports/index.ts'
import { appendEvents, trimLog } from '../activity/log.ts'
import { readDoneTimes, recordDone, writeDoneTimes } from '../agency-runtime/done-at.ts'
import { boardEvents } from '../activity/board-events.ts'
import { readPrAuthors, trimPrAuthors } from '../team/pr-authors.ts'
import { trimStateLog } from '../team/state-log.ts'
import { recordCompletions } from '../sprint/completion.ts'
import { FetchError, saveFailedFetch } from './fetch-log.ts'
import { noteScope } from './scopes.ts'
import { BoardReadHeld, obtainBoard, recordCost } from './shared.ts'
import { clearRefreshFailure, failureOf, writeRefreshFailure } from './refresh-failure.ts'
import { logError, readJson, releaseLock, tryLock, writeJson, type Paths } from '../store.ts'
import { withAssignee } from '../compat.ts'
import { pruneStandby } from '../members/standby.ts'
import { latestAnswers } from '../requests/answered.ts'
import { readRequests } from '../requests/store.ts'
import { ticketScope } from '../tickets/scope.ts'
import { noteReadySince, type ReadySince } from '../team/staffing.ts'
import { unreadLine, type BlockedByUnread, withBlockedBy } from './blocked-by-read.ts'
import { withDerivedBlocks, withoutDerivedBlocks } from './derived-block.ts'
import type { Snapshot } from './types.ts'

/** A saved board copy, with every item's `tanto` read as `assignee`. */
function readSnapshot(path: string): Snapshot | null {
  const snapshot = readJson<Snapshot | null>(path, null)
  return snapshot === null ? null : { ...snapshot, items: snapshot.items.map(withAssignee) }
}

/**
 * The board copy, with the reason that stands for what stops each issue (board/derived-block.ts): the open issues that block it and the requests that wait for an
 * answer and name it. The copy is as the board holds it when there is no configuration to read the reasons from.
 */
export function loadSnapshot(p: Paths): Snapshot | null {
  const raw = readSnapshot(p.snapshot)
  return raw === null ? null : derivedFrom(p, raw)
}

function derivedFrom(p: Paths, snapshot: Snapshot): Snapshot {
  const config = loadConfig(p.dir)
  return config === null ? snapshot : withDerivedBlocks(snapshot, readRequests(p), config)
}

/** Saves the board copy as the board holds it: a reason that stood for a derived block is never written as one a person set. */
export function saveSnapshot(p: Paths, snapshot: Snapshot): void {
  writeJson(p.snapshot, withoutDerivedBlocks(snapshot))
}

/** The board copy from the last successful re-fetch. It is the baseline for the comparison that finds Done issues, and is kept separate from the board copy (loadSnapshot) that the hook writes after correcting Status. */
export function loadFetchedSnapshot(p: Paths): Snapshot | null {
  return readSnapshot(p.fetchedSnapshot)
}

export function isStale(snapshot: Snapshot | null, config: Config, now: Date): boolean {
  return snapshot === null || now.getTime() - Date.parse(snapshot.fetchedAt) > config.refreshSeconds * 1000
}

/** Whether the board copy is stale and refreshSeconds have passed since the last attempt. So that repeated failures do not use up the limit on calls to the board's host. */
export function isRefreshDue(p: Paths, config: Config, now: Date): boolean {
  if (!isStale(loadSnapshot(p), config, now)) return false
  const attemptedAt = readJson<string | null>(p.refreshAttempt, null)
  return attemptedAt === null || now.getTime() - Date.parse(attemptedAt) > config.refreshSeconds * 1000
}

/**
 * A record of issues that went from In Progress to Done. The board copy has already been written by then, so even on failure the re-fetch stays successful and the failure is left in errors.log.
 * Returns whether the record succeeded. On failure, the comparison baseline (the last fetched board copy) is not advanced, and the next re-fetch finds the same issue again.
 */
function noteCompletions(p: Paths, previous: Snapshot | null, fresh: Snapshot, config: Config, now: Date, source: BoardSource): boolean {
  try {
    recordCompletions(p, previous, fresh, config, now, source.statusEvents)
    return true
  } catch (error) {
    logError(p, 'completions', error)
    return false
  }
}

/** Writes what the read shows the team did to the activity log. A failure is left in errors.log; it never fails the re-fetch. */
function noteActivity(p: Paths, previous: Snapshot | null, fresh: Snapshot, config: Config, now: Date): void {
  try {
    appendEvents(p.activityLog, boardEvents(previous, fresh, config, readPrAuthors(p.prAuthors)), now)
    trimLog(p.activityLog, now)
    trimStateLog(p.memberStates, now)
    trimPrAuthors(p.prAuthors, now)
  } catch (error) {
    logError(p, 'activity', error)
  }
}

/** Records the items that reached done since the previous read. A failure is left in errors.log; it never fails the re-fetch. */
function noteDone(p: Paths, previous: Snapshot | null, fresh: Snapshot, config: Config): void {
  try {
    const prior = readDoneTimes(p.doneTimes)
    const next = recordDone(previous, fresh, config, prior)
    if (next !== prior) writeDoneTimes(p.doneTimes, next)
  } catch (error) {
    logError(p, 'done-at', error)
  }
}

/** Leaves what a refresh did not read of the blockers in errors.log and in a record the lint reads; the record goes when a refresh reads them. */
function noteUnread(p: Paths, unread: BlockedByUnread | null): void {
  try {
    if (unread === null) writeJson(p.blockedByUnread, null)
    else {
      logError(p, 'blocked-by', unreadLine(unread))
      writeJson(p.blockedByUnread, unread)
    }
  } catch (error) {
    logError(p, 'blocked-by', error)
  }
}

/** Keeps when each issue that is ready and waits unassigned was first seen ready (T-NEEDS-MEMBERS). A failure is left in errors.log; it never fails the re-fetch. */
function noteReady(p: Paths, snapshot: Snapshot, config: Config, now: Date): void {
  try {
    const before = readJson<ReadySince>(p.readySince, {})
    const next = noteReadySince(before, snapshot, config, ticketScope(config.launch?.ticket, p.dir), now)
    if (next !== before) writeJson(p.readySince, next)
  } catch (error) {
    logError(p, 'ready-since', error)
  }
}

/** Re-fetches the board and writes it to the board copy. Does nothing if another process is re-fetching. */
export function refreshSnapshot(p: Paths, config: Config, now: Date, source: BoardSource): Snapshot | null {
  if (!tryLock(p.refreshLock)) return null
  try {
    writeJson(p.refreshAttempt, now.toISOString())
    // The comparison baseline is the board copy from the last successful re-fetch. The board copy (loadSnapshot) in which the hook corrected Status after a script that rewrites Status (scripts.setStatus)
    // is already Done, so the change from In Progress to Done is not visible and it is not used. If there is none yet (the very first run), the current board copy is used
    const earlier = readSnapshot(p.snapshot)
    const previous = loadFetchedSnapshot(p) ?? earlier
    const obtained = obtainBoard(p, config, now, source)
    const { snapshot, unread } = withBlockedBy(obtained.snapshot, earlier, config, source, now)
    noteUnread(p, unread)
    recordCost(p.graphqlCost, obtained, now)
    noteScope(p, config, source, now)
    saveSnapshot(p, snapshot)
    clearRefreshFailure(p.refreshFailure)
    noteActivity(p, previous, snapshot, config, now)
    const requests = readRequests(p)
    pruneStandby(p.memberStandby, snapshot, config, now, latestAnswers(requests), requests)
    noteDone(p, previous, snapshot, config)
    if (noteCompletions(p, previous, snapshot, config, now, source)) writeJson(p.fetchedSnapshot, snapshot)
    const derived = withDerivedBlocks(snapshot, readRequests(p), config)
    noteReady(p, derived, config, now)
    return derived
  } catch (error) {
    // Held back to leave the hour's points to others, with no copy to use: the board copy there is stays as it is, and that is no error.
    if (error instanceof BoardReadHeld) return loadSnapshot(p)
    logError(p, 'refresh', error)
    writeRefreshFailure(p.refreshFailure, failureOf(error, now))
    if (error instanceof FetchError) saveFailedFetch(p, now, error.raw)
    return null
  } finally {
    releaseLock(p.refreshLock)
  }
}
