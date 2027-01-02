import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { makeFinding, type Finding } from '../findings/types.ts'
import { programNameOf } from '../hooks/program-name.ts'
import { isPidAlive, readDropJson, readJson, replaceFile, withLock } from '../store.ts'
import { clearTaken, notesToRead, removeAsRead, seenAt, type Report } from './drop-folder.ts'
import { isSoundShellNote, type NoteNames } from './drop-notes.ts'
import type { Identity } from './identity.ts'

/**
 * A session that waits for its own shell command (a Bash call that has not returned). The `PreToolUse` hook notes the call, and any later `PostToolUse` of the
 * session (the call's own, or another tool's), the next prompt, the end of the turn and the end of the session remove the note, so what is left is a call that is
 * still running. A call that fails raises no `PostToolUse` of its own, and the next tool the session uses ends it. So a command that runs while another tool of the same
 * turn returns (several calls at once) is not followed any longer. A call that runs in the background returns at once and is not noted.
 *
 * Only the name of the program is kept (`cargo`, `npm`, `ssh`), never an argument: see `programNameOf`. The note is a file of its own for each session under the state
 * directory, readable by the user only, and it is removed when the call ends, and when a reader finds its session gone.
 */

/** How long a shell command may run before the session is reported as waiting for it. */
export const SHELL_WAIT_MINUTES = 30

/** What is kept for one session: who it is, and the shell call it is waiting for. */
export type ShellRunFile = { readonly sessionId: string; readonly name: string; readonly pid: number | null; readonly run: { readonly since: string; readonly command: string } }

const isFile = (value: unknown): value is ShellRunFile =>
  typeof value === 'object' && value !== null && typeof (value as ShellRunFile).sessionId === 'string' && typeof (value as ShellRunFile).name === 'string' && typeof (value as ShellRunFile).run === 'object' && (value as ShellRunFile).run !== null

const fileOf = (dir: string, sessionId: string): string => join(dir, `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)

/** The events after which the session's shell call has returned or will not. */
const ENDS: readonly string[] = ['PostToolUse', 'PostToolUseFailure', 'UserPromptSubmit', 'Stop', 'SessionEnd', 'StopFailure']

/** Notes or removes the session's shell call for a hook event. Only Bash is a wait: a Monitor answers at once and runs beside the session. */
export function noteShellRun(dir: string, identity: Identity, event: string, input: Readonly<Record<string, unknown>>, now: Date): void {
  const path = fileOf(dir, identity.sessionId)
  const toolInput = (input.tool_input ?? {}) as { command?: unknown; run_in_background?: unknown }
  const isStart = event === 'PreToolUse' && input.tool_name === 'Bash' && typeof toolInput.command === 'string' && toolInput.run_in_background !== true
  if (!isStart && !ENDS.includes(event)) return
  // Most events end nothing: only a session with a note takes the lock.
  if (!isStart && !existsSync(path)) return
  // The lock is made in the same folder, so the folder is made first, for the user only.
  if (isStart) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // A folder that another user made for these notes (a drop folder) is not this user's to close.
    if (statSync(dir).uid === process.getuid?.()) chmodSync(dir, 0o700)
  }
  const write = () => {
    // The note of one session is another's to leave alone: a session id is not a secret, so the name that wrote the note is the one that may change or remove it.
    const before = readJson<unknown>(path, null)
    if (isFile(before) && before.name !== identity.name) return
    if (!isStart) return rmSync(path, { force: true })
    const file: ShellRunFile = { sessionId: identity.sessionId, name: identity.name, pid: identity.pid, run: { since: now.toISOString(), command: programNameOf(toolInput.command as string) } }
    replaceFile(path, `${JSON.stringify(file)}\n`)
  }
  if (withLock(`${path}.lock`, 1000, write) === null) write()
}

/** A session of a known process is there while the process is; one whose process is not known, for `UNKNOWN_PROCESS_HOURS` hours after its call began. */
const UNKNOWN_PROCESS_HOURS = 6
const isStillThere = (file: ShellRunFile, since: string, now: Date): boolean =>
  file.pid === null ? now.getTime() - Date.parse(since) < UNKNOWN_PROCESS_HOURS * 3_600_000 : isPidAlive(file.pid)

/** The notes of the harness's own folder, which its own hooks alone write. */
function ownNotes(dir: string): readonly string[] {
  try {
    return readdirSync(dir).filter((name) => name.endsWith('.json'))
  } catch {
    return []
  }
}

/**
 * What the sessions that are still there wait for. The file of a session that is gone (or whose note is not one) is removed; out of a drop folder only by a reader
 * that gives `report`, whose folder it is.
 */
export function readShellRuns(dir: string, now: Date, isDrop = false, sessions: NoteNames = null, ownUid: number | undefined = process.getuid?.(), teamUid?: number, report?: Report): readonly ShellRunFile[] {
  const taken = isDrop ? notesToRead(dir, report) : { names: ownNotes(dir), isOver: false }
  const files = taken.names.map((name) => {
    const path = join(dir, name)
    // Looked at before the read, so that a note written after it is not taken for the one that was read.
    const seen = isDrop ? seenAt(path) : undefined
    const file = isDrop ? readDropJson<unknown>(path, null, ownUid, undefined, teamUid) : readJson<unknown>(path, null)
    // A note in a drop folder was written by the team's user, which may write anything: it counts only in the harness's own shape, and of a session that is named.
    if (isFile(file) && (!isDrop || (sessions !== null && isSoundShellNote(file, sessions))) && isStillThere(file, file.run.since, now)) return { file: name, note: file, seen }
    if (!isDrop) rmSync(path, { force: true })
    else if (report !== undefined) removeAsRead(path, seen)
    return { file: name, note: null, seen: undefined }
  })
  if (taken.isOver && report !== undefined) return clearTaken(dir, files, (one) => one.run.since)
  return files.flatMap(({ note }) => (note === null ? [] : [note]))
}

const minutesSince = (from: string, now: Date): number => Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000))

/** M-SHELL-WAIT: a session has waited for its own shell command for `SHELL_WAIT_MINUTES` minutes or more. The command is named so that the lead can tell a build from a hang. */
export function lintShellWaits(files: readonly ShellRunFile[], now: Date): readonly Finding[] {
  return files.flatMap((file) => {
    const { run } = file
    if (Number.isNaN(Date.parse(run.since))) return []
    const minutes = minutesSince(run.since, now)
    if (minutes < SHELL_WAIT_MINUTES) return []
    return [
      makeFinding({
        rule: 'M-SHELL-WAIT',
        subject: file.name,
        keySuffix: run.since,
        severity: 'medium',
        minutes,
        message: `${file.name} has waited ${minutes} minutes for its own shell command: ${run.command}`,
        fix: 'Look at its window: a build or a test that runs this long is fine (acknowledge it), a command that hangs is not. Interrupt it (Escape) or tell the session what to do',
      }),
    ]
  })
}
