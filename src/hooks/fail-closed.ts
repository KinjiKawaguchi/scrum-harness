import { logError, type Paths } from '../store.ts'
import type { HookResult } from './handlers.ts'

/** What a `PreToolUse` that could not decide answers: a refusal that says nothing of what failed (it could name a path or a setting). */
export const COULD_NOT_DECIDE: HookResult = {
  exitCode: 0,
  stdout: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'scrum-harness: the guard could not decide on this call, so it is refused' } },
}

/** Records a failure of a hook. A log that cannot be written must neither turn a refusal into a failure nor stop a hook. */
export function logFailure(p: Paths, where: string, error: unknown): void {
  try {
    logError(p, where, error)
  } catch {
    // Nowhere left to tell it.
  }
}

/**
 * Runs the work of a hook for a team whose configuration file exists. A failure is recorded, with its cause, and it ends the hook with exit 0 and nothing said, since a
 * hook must not stop the session; except at `PreToolUse`, where saying nothing lets the call run as if no guard had spoken, so a call the guard could not decide on is refused.
 */
export function guarded(event: string, p: Paths, work: () => HookResult): HookResult {
  try {
    return work()
  } catch (error) {
    logFailure(p, `hook ${event}`, error)
    return event === 'PreToolUse' ? COULD_NOT_DECIDE : { exitCode: 0 }
  }
}
