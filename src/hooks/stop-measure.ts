import { existsSync, linkSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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

/**
 * Claims the measurement of a member: written once, by whoever gets there first. Two Stop hooks of one member can both find no file and both measure; the text
 * is written aside and put in place with a hard link, which fails when the file is there, so the later one never replaces the first, and what is read is
 * always a whole file. Never throws: the hook goes on without it.
 */
export function noteStopMeasure(dir: string, measure: StopMeasure): void {
  const path = stopMeasurePath(dir, measure.member)
  const aside = `${path}.${process.pid}.tmp`
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(aside, `${JSON.stringify(measure)}\n`, { mode: 0o600 })
    linkSync(aside, path)
  } catch {
    // The file is there already (another hook claimed it first), or it cannot be written: a measurement is a help, not a part of the hook.
  } finally {
    rmSync(aside, { force: true })
  }
}
