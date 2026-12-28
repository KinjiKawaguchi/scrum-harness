import type { HookGap } from '../hooks-standing.ts'
import type { SessionSignal } from '../team/types.ts'

/** The name and pid looked up from the session records. name is null if not found. */
export type SessionEntry = { readonly name: string | null; readonly pid: number | null }

/** How a session's last turn ended when it ended in an API error, as the session's own record says. */
export type TurnError = {
  /** The kind Claude Code records (`invalid_request`, `rate_limit`, ...) */
  readonly error: string
  /** The first line of the message it shows */
  readonly text: string
  /** When it happened (ISO 8601) */
  readonly at: string
  /** How many of the latest replies in a row were errors (the person's messages between them do not count) */
  readonly count: number
  /** Whether the error is the very last thing in the record: nothing came after it */
  readonly isLast: boolean
}

/**
 * What a settings file of Claude Code says of the harness's `scrum watch` hook: the shortest timeout among its entries, in seconds (null when an entry has none),
 * and the names of the live sessions that run under that file's configuration directory (null when it cannot be told which directory a session record belongs to).
 */
export type WatchHookTimeout = { readonly path: string; readonly seconds: number | null; readonly sessions: readonly string[] | null }

/**
 * What a settings file of Claude Code says of the harness's hooks: what keeps them from running as an install wrote them, each `bin/scrum` of another checkout that they run from (and whether it is there),
 * the hooks and plugins that are not the harness's, each by its event and a fingerprint, and the live sessions under the directory (null as in `WatchHookTimeout`).
 */
export type HookFile = {
  readonly path: string
  readonly sessions: readonly string[] | null
  readonly gaps: readonly HookGap[]
  readonly elsewhere: readonly { readonly bin: string; readonly isThere: boolean }[]
  readonly others: readonly { readonly label: string; readonly print: string }[]
}

/** An agent session's name and activity. */
export type SessionDirectory = {
  /** From session_id, looks up that session's name (the name shown in ListAgents) and pid */
  readonly find: (sessionId: string) => SessionEntry
  /** Activity signals of running sessions. Unreadable ones are dropped */
  readonly signals: () => readonly SessionSignal[]
  /** The API error that ended the session's last turn, or null (its last reply was not one, or the record cannot be read). Absent when the adapter cannot tell */
  readonly turnError?: (sessionId: string) => TurnError | null
  /** The Claude Code version the session runs, as its record says; null when it cannot be told. Absent when the adapter cannot tell */
  readonly version?: (sessionId: string) => string | null
  /**
   * Whether the session was started with the node's MCP entry, as its command line says: true or false when the line can be read, null when it cannot (the
   * process is gone, or the adapter does not know it). An entry added after the start, in the user's configuration, is not in the command line. Absent when the adapter cannot tell
   */
  readonly hasMcpEntry?: (sessionId: string) => boolean | null
  /** The settings files, of the Claude Code directories the harness knows, that hold a `scrum watch` hook: its timeout there, and which sessions run under the directory. Absent when the adapter cannot tell */
  readonly watchHookTimeouts?: () => readonly WatchHookTimeout[]
  /** What every settings file, of the Claude Code directories the harness knows, says of the harness's hooks; `tools` are the configured `hookTools`. Absent when the adapter cannot tell */
  readonly hookFiles?: (tools: readonly string[]) => readonly HookFile[]
}
