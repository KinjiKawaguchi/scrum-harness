/**
 * Whether the copy of a team that has one is kept up. The account that writes it notes in the state folder when it last did and when it last could not, and the lint
 * says of a copy that is no longer written. Being old alone refuses no call.
 */
import { makeFinding, type Finding } from '../findings/types.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import { rmSync } from 'node:fs'
import { readJson, writeJson, type Paths } from '../store.ts'
import { locateView } from './location.ts'

/** Three turns of the timer, which refreshes every 300 seconds. */
const STALE_MS = 900_000

/** How far in the future a note may be dated before it says nothing of the copy's age: a clock that is set right moves by less. */
const AHEAD_MS = 60_000

type Failure = { readonly at: string; readonly reason: string }

export type ViewHealth = { readonly writtenAt: string | null; readonly failure: Failure | null }

/** `reason`: why the writing failed, or null where it did not. A writing that succeeds takes the note of a failure away, whatever the two are dated. */
export function noteWriting(p: Paths, now: Date, reason: string | null): void {
  const at = now.toISOString()
  try {
    if (reason !== null) return writeJson(p.viewFailed, { at, reason })
    writeJson(p.viewWritten, { at })
    rmSync(p.viewFailed, { force: true })
  } catch {
    // An account that cannot write the state: the copy ages, and the lint of the account that can says so.
  }
}

/** Null for a team that has no copy. */
export function viewHealth(p: Paths): ViewHealth | null {
  if (p.isDropUser || locateView(p.viewMarker, p.dir) === null) return null
  return { writtenAt: readJson<{ readonly at: string } | null>(p.viewWritten, null)?.at ?? null, failure: readJson<Failure | null>(p.viewFailed, null) }
}

const finding = (keySuffix: string, severity: Finding['severity'], message: string, fix: string): Finding => makeFinding({ rule: 'M-VIEW', subject: 'copy', keySuffix, severity, message, fix })

export function lintView(health: ViewHealth | null, now: Date): readonly Finding[] {
  if (health === null) return []
  const { writtenAt, failure } = health
  const last = writtenAt === null ? 'it was never written' : `it was last written at ${writtenAt}`
  const writeNow = `${SCRUM_CLI} refresh`
  if (failure !== null) {
    const message = `The copy that the team's sessions are to be judged from could not be written at ${failure.at}: ${failure.reason}. A change since then is not in it; ${last}`
    return [finding('failed', 'high', message, `Put right what the reason says, then run ${writeNow}, which writes the copy again`)]
  }
  if (writtenAt === null) {
    return [finding('stale', 'medium', "The copy that the team's sessions are to be judged from was never written", `Run ${writeNow}, which writes it; if this stays, the errors log says why`)]
  }
  const age = now.getTime() - Date.parse(writtenAt)
  if (age <= STALE_MS && age >= -AHEAD_MS) return []
  const why = age < 0 ? `${last}, which is later than now, so its age cannot be told` : `${last}, and a later change of the settings or the board may not be in it`
  const message = `The copy that the team's sessions are to be judged from is not kept up: ${why}`
  return [finding('stale', 'medium', message, `See with ${SCRUM_CLI} schedule status that the timer runs, and read the errors log; ${writeNow} writes the copy now`)]
}
