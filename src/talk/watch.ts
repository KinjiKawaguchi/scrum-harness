import { hasCodeChanged, SOURCE_DIR } from '../code-change.ts'
import { logError, releaseLock, tryLock, type Paths } from '../store.ts'
import { waitLooking, type Inbox } from './wait.ts'

/**
 * The watch of a member that takes messages but has no work handed over by dispatch: it only looks at the inbox, every 2 seconds, and wakes the idle session
 * (exit 2) with a message that arrives. One per member (the lock the dispatch watch uses, so the two are never both running for one member). It does no board
 * work: the other watches of the team do it.
 */
export async function runMessageWatch(p: Paths, memberName: string, options: { readonly maxMs: number; readonly intervalMs: number; readonly inbox: Inbox }): Promise<string | null> {
  const lock = p.memberWatchLock(memberName)
  if (!tryLock(lock)) return null
  const startedAt = Date.now()
  const deadline = startedAt + options.maxMs
  try {
    while (Date.now() < deadline && !hasCodeChanged(SOURCE_DIR, startedAt)) {
      const taken = options.inbox() ?? (await waitLooking(options.intervalMs, options.inbox))
      if (taken !== null) return taken
    }
    return null
  } catch (error) {
    logError(p, 'message-watch', error)
    return null
  } finally {
    releaseLock(lock)
  }
}
