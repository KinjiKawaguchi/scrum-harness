import { setTimeout as sleep } from 'node:timers/promises'
import { statSync } from 'node:fs'
import { talkOf } from '../agency-runtime/config.ts'
import { configPath, loadConfig, type Config } from '../config.ts'
import type { AgentRecordReader } from '../ports/index.ts'
import { deliverFor } from './agent-deliver.ts'
import { talkWithFor } from './target.ts'

/**
 * How a watch looks for the owner's messages: every 2 seconds, in the same loop that does the board work at its own pace, with one directory read of a
 * participant's inbox (empty in the usual case), so a person waiting for an answer waits for seconds and not for the 30 seconds the board work takes.
 * What the inbox gives is the text that wakes the idle session (exit 2).
 */

export const INBOX_POLL_MS = 2000

/** How long a watch lives and how it is paced. Without messages it ends after 50 minutes, as it always did; with them it lives for hours, so that an idle session can be reached. */
export const WATCH_MAX_MS = 50 * 60_000
export const TALK_WATCH_MAX_MS = 8 * 60 * 60_000
export const WATCH_INTERVAL_MS = 30_000

/** The hook's timeout must outlast the watch, or the session's runtime kills it first. */
const TIMEOUT_MARGIN_SECONDS = 100

export const watchMaxMsOf = (config: Config | null): number => (config !== null && talkOf(config) !== null ? TALK_WATCH_MAX_MS : WATCH_MAX_MS)
export const watchTimeoutSecondsOf = (config: Config | null): number => Math.ceil(watchMaxMsOf(config) / 1000) + TIMEOUT_MARGIN_SECONDS

/** What a watch calls to take a queued message: the text to wake the session with, or null. */
export type Inbox = () => string | null

/** When the configuration file was last written, or null when it cannot be read. */
function writtenAt(dir: string): number | null {
  try {
    return statSync(configPath(dir)).mtimeMs
  } catch {
    return null
  }
}

/**
 * The inbox of a session whose member takes messages, or undefined when messages are off or the member takes none. A watch lives for hours, so the check made
 * before a message is shown (`talk.custody` and the rest of the talk section) reads the configuration again whenever the file was written since, and goes on with
 * the last good one when the file cannot be read at that moment.
 */
export function inboxFor(p: { readonly talk: string; readonly dir: string }, config: Config, name: string, sessionId: string | undefined, records: AgentRecordReader | null): Inbox | undefined {
  if (sessionId === undefined || talkOf(config) === null || talkWithFor(config, name) === null) return undefined
  let current = config
  let seen = writtenAt(p.dir)
  return () => {
    const written = writtenAt(p.dir)
    if (written !== null && written !== seen) {
      seen = written
      current = loadConfig(p.dir) ?? current
    }
    return deliverFor(p.talk, current, name, new Date(), sessionId, records)
  }
}

/** Waits `ms`, looking at the inbox every `pollMs`. Returns what the inbox gave, or null when the time passed without it. */
export async function waitLooking(ms: number, inbox: Inbox | undefined, pollMs: number = INBOX_POLL_MS): Promise<string | null> {
  if (inbox === undefined) {
    await sleep(ms)
    return null
  }
  const end = Date.now() + ms
  while (Date.now() < end) {
    await sleep(Math.max(0, Math.min(pollMs, end - Date.now())))
    const taken = inbox()
    if (taken !== null) return taken
  }
  return null
}
