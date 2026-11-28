import { hasCodeChanged } from './code-change.ts'

/** The exit code of a watch that ended because the harness's source changed: `bin/scrum` starts it again, with the new code, in the same process the session's runtime waits on. */
export const WATCH_RESTART_EXIT = 75

/** The exit code that wakes an idle session (`asyncRewake`): the text on stderr is what it reads. */
export const WATCH_WAKE_EXIT = 2

/**
 * How a watch command ends. A text to wake the session with is written and the code is 2, whatever else happened. Without one, a watch that ended because the
 * source under `sourceDir` changed since it started exits 75, so that it is started again with the new code, and any other end is 0 (nothing to wake for, and
 * nothing to start again).
 */
export function endWatch(message: string | null, sourceDir: string, startedAt: number, write: (text: string) => void): number {
  if (message !== null) {
    write(message)
    return WATCH_WAKE_EXIT
  }
  return hasCodeChanged(sourceDir, startedAt) ? WATCH_RESTART_EXIT : 0
}
