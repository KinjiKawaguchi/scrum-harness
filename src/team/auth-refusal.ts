import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { makeFinding, type Finding } from '../findings/types.ts'
import { isPidAlive, readDropJson, readJson, withLock, writeJson } from '../store.ts'
import { printable } from '../talk/text-rule.ts'
import { clearTaken, notesToRead, seenAt, type Report } from './drop-folder.ts'
import { isSoundRefusalNote, type NoteNames } from './drop-notes.ts'
import type { Identity } from './identity.ts'

/**
 * A session whose last turn ended with an authentication refusal (`StopFailure` with the error `authentication_failed`): its login has expired and cannot be
 * renewed from the session, so it waits at its prompt for a message it cannot answer. The hook notes the refusal with the login the session runs under, and the
 * next sign that the session works again (its next prompt or tool, a new start, the end of the session) forgets it.
 */

/** How long the record of a session whose process is not known stays. */
const UNKNOWN_PROCESS_HOURS = 6
const LOGIN_MAX = 100

export type AuthRefusal = {
  readonly sessionId: string
  readonly name: string
  readonly pid: number | null
  readonly at: string
  readonly login: string
  /** The operating-system user the session runs as, when it is not the harness's: the configuration names it, never the note */
  readonly user?: string
}

const isRefusal = (value: unknown): value is AuthRefusal =>
  typeof value === 'object' && value !== null && typeof (value as AuthRefusal).sessionId === 'string' && typeof (value as AuthRefusal).name === 'string' && typeof (value as AuthRefusal).at === 'string' && typeof (value as AuthRefusal).login === 'string'

/** Whether a turn ended because the login was refused: the session cannot go on until it is logged in again. */
export const isAuthRefusal = (event: string, input: Readonly<Record<string, unknown>>): boolean => event === 'StopFailure' && input.error === 'authentication_failed'

const fileOf = (dir: string, sessionId: string): string => join(dir, `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)

/** The events after which the session works again. */
const RECOVERS: readonly string[] = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'SessionEnd']

/** Notes the refusal of an event, or forgets the session's earlier one when the event shows it works again. `login` is the configuration directory of the session's login. */
export function noteAuthRefusal(dir: string, identity: Identity, event: string, input: Readonly<Record<string, unknown>>, login: string, now: Date): void {
  const path = fileOf(dir, identity.sessionId)
  const isRefused = isAuthRefusal(event, input)
  if (!isRefused && !RECOVERS.includes(event)) return
  const write = () => {
    // The note of one session is another's to leave alone: a session id is not a secret, so the name that wrote the note is the one that may change or remove it.
    const before = readJson<unknown>(path, null)
    if (isRefusal(before) && before.name !== identity.name) return
    if (isRefused) writeJson(path, { sessionId: identity.sessionId, name: identity.name, pid: identity.pid, at: now.toISOString(), login: printable(login, LOGIN_MAX) } satisfies AuthRefusal)
    else if (isRefusal(before)) rmSync(path, { force: true })
  }
  if (withLock(`${path}.lock`, 1000, write) === null) write()
}

/** The notes of the harness's own folder, which its own hooks alone write. */
function ownNotes(dir: string): readonly string[] {
  try {
    return readdirSync(dir).filter((name) => name.endsWith('.json'))
  } catch {
    return []
  }
}

/**
 * The refusals of sessions that are still there: the process is alive, or is not known and the refusal is not older than six hours. `owned` is given by a reader
 * whose drop folder this is: it is told of notes that wait, and then what the reading took and does not need is removed (`clearTaken`). Without it the folder is only
 * read.
 */
export function readAuthRefusals(dir: string, now: Date, isDrop = false, sessions: NoteNames = null, userOf: (name: string) => string | undefined = () => undefined, ownUid: number | undefined = process.getuid?.(), teamUid?: number, owned?: Report): readonly AuthRefusal[] {
  const taken = isDrop ? notesToRead(dir, owned) : { names: ownNotes(dir), isOver: false }
  const stillThere = (name: string): AuthRefusal | null => {
    const one = isDrop ? readDropJson<unknown>(join(dir, name), null, ownUid, undefined, teamUid) : readJson<unknown>(join(dir, name), null)
    if (!isRefusal(one) || (isDrop && (sessions === null || !isSoundRefusalNote(one, sessions)))) return null
    const isThere = one.pid === null ? now.getTime() - Date.parse(one.at) < UNKNOWN_PROCESS_HOURS * 3_600_000 : isPidAlive(one.pid)
    // The note's own words about the user are not kept: the configuration says who the user is.
    return isThere ? { sessionId: one.sessionId, name: one.name, pid: one.pid, at: one.at, login: one.login, ...(isDrop && userOf(one.name) !== undefined ? { user: userOf(one.name) as string } : {}) } : null
  }
  // Each is looked at before it is read, so that a note written after that is not taken for the one that was read.
  const read = taken.names.map((file) => {
    const seen = taken.isOver ? seenAt(join(dir, file)) : undefined
    return { file, seen, note: stillThere(file) }
  })
  if (taken.isOver && owned !== undefined && sessions !== null) return clearTaken(dir, read, (one) => one.at)
  return read.flatMap(({ note }) => (note === null ? [] : [note]))
}

/**
 * M-AUTH-REFUSED: at once, high: a session cannot work until its login is renewed. The login is named when the node knows it (`knownLogins`: the login directories of its
 * funding sources), so that one login that failed for several sessions is seen as one; a login that only a note names is not repeated, since the note's writer chose it, and the
 * advice never sends anyone to a directory a note named. A session that runs as an operating-system user of its own is logged in again as that user.
 */
export function lintAuthRefusals(refusals: readonly AuthRefusal[], now: Date, knownLogins: ReadonlySet<string> | null = null): readonly Finding[] {
  return refusals.map((one) => {
    const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(one.at)) / 60_000))
    const isKnown = one.user === undefined && (knownLogins === null || knownLogins.has(one.login))
    const moved = `a member is moved to another login at once when \`launch.funding.autoMove\` is on (or by \`scrum member move ${one.name} --refused\`); a ticket session is not moved, so log in again, or end it`
    const how =
      one.user !== undefined
        ? `Log in again as ${one.user} (\`sudo -u ${one.user} -H claude\`, then /login)`
        : isKnown
          ? `Log in again for ${printable(one.login, 100)} (\`claude\` with CLAUDE_CONFIG_DIR set to it, then /login)`
          : 'Log in again for the login of that session'
    return makeFinding({
      rule: 'M-AUTH-REFUSED',
      subject: one.name,
      keySuffix: one.at,
      severity: 'high',
      minutes,
      message: `${one.name} was refused its login${isKnown ? ` (${printable(one.login, 100)})` : one.user === undefined ? '' : ` (the login of ${one.user})`} ${minutes} minutes ago and waits at its prompt: the login has expired and the session cannot renew it`,
      fix: `${how}; ${moved}`,
    })
  })
}
