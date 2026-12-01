import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { writeJson } from '../store.ts'

/**
 * What is measured at a real member's first `Stop` after the owner's message was delivered to it, to settle two things that tests built from a transcript's shape
 * cannot: whether the hook's payload carries `last_assistant_message` at all, and whether the last response line of the transcript (or of a Codex rollout) is
 * already written when the hook runs. It is one file for each member, written once, under the talk directory, and it holds no text: the names of the payload's
 * keys, never their values, and times. `docs/agency-runtime.md` says what it is for and what to do with what it shows.
 */
export type StopMeasure = {
  readonly member: string
  /** The product of the member's session, as its settings say (the transcript reader serves both) */
  readonly product: 'claude-code' | 'codex'
  readonly measuredAt: string
  /** The payload has a `last_assistant_message` with text in it */
  readonly payloadHasLastMessage: boolean
  /** The names of the payload's keys, in order, so a field under another name shows too */
  readonly payloadKeys: readonly string[]
  /**
   * How long after the hook started the reader first gave the turn's last reply: 0 when it was there at once, and then in steps of the poll; null when it was not
   * there within `waitedMs`, which is what "the final line is still unwritten when the hook runs" looks like
   */
  readonly transcriptReadyAfterMs: number | null
  readonly waitedMs: number
}

export const stopMeasurePath = (dir: string, member: string): string => join(dir, `stop-measure-${member}.json`)

export const hasStopMeasure = (dir: string, member: string): boolean => existsSync(stopMeasurePath(dir, member))

/** Writes the measurement (the caller measures a member once). Never throws: the hook goes on without it. */
export function noteStopMeasure(dir: string, measure: StopMeasure): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeJson(stopMeasurePath(dir, measure.member), measure)
  } catch {
    // A measurement is a help, not a part of the hook.
  }
}
