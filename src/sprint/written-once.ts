import { join } from 'node:path'
import { sharedDir } from '../board/shared.ts'
import type { BoardSource } from '../ports/index.ts'
import { onceUnderLock, readJson, writeJson } from '../store.ts'

/** What the teams that read one board copy keep of the Overrun they wrote: the checkpoint it was written for (its scheduled time, ISO 8601), and when. */
type Written = { readonly checkpoint?: string; readonly at?: string }

/** The file the teams that read the same board copy keep that record in, or null when the board is not shared. */
export const checkpointWrittenPath = (board: BoardSource, directory: string | null = sharedDir()): string | null =>
  board.shared === undefined || directory === null ? null : join(directory, `checkpoint-${board.shared.key}.json`)

/**
 * Runs `write` for a checkpoint unless a team that reads the same board copy wrote the Overrun of that checkpoint already (or is writing it now): the teams see the same
 * issues, so one write does for all. Under a lock, so two teams that record at once do not both write. `'written'` when this call wrote, `'skipped'` when another team did
 * (or holds the lock). A board that is not shared is always written. `write` says whether it wrote anything: a write that failed in full claims nothing, so that the
 * next team to record the checkpoint tries again (`'failed'`).
 */
export function writeOncePerBoard(path: string | null, checkpoint: Date, now: Date, write: () => boolean): 'written' | 'skipped' | 'failed' {
  if (path === null) return write() ? 'written' : 'failed'
  const done = onceUnderLock(path, (): 'written' | 'skipped' | 'failed' => {
    if (readJson<Written>(path, {}).checkpoint === checkpoint.toISOString()) return 'skipped'
    if (!write()) return 'failed'
    writeJson(path, { checkpoint: checkpoint.toISOString(), at: now.toISOString() })
    return 'written'
  })
  return done ?? 'skipped'
}
