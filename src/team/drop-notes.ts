import { printable } from '../talk/text-rule.ts'

/**
 * What a note that the team's own user wrote (a file in a drop folder) or that another machine reported must hold before the harness believes it: the writer is not the
 * harness, so a name, a program name, a time and a login are each checked against the shape the harness itself writes, and a note that is not of that shape is thrown away.
 * A note may only be of a session this machine runs for a ticket (`names`), so that no one can make a finding of another team's member or of the lead.
 */

/** The name of a program only, as `programNameOf` writes it: no space, no argument. */
export const PROGRAM = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/
/** A name of a ticket session (`app-42`). */
export const NOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
const LOGIN_MAX = 100
const ID_MAX = 200

export const isNoteTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value))

/** A login as a line may show it: not empty, not long, with no control, bidirectional or other hidden character. */
export const isCleanLogin = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && printable(value, LOGIN_MAX) === value

/** The ticket sessions that run as a user of their own, by name: the only ones a note in a drop folder may be of, since the user writes nothing for a session of the harness's own user. */
export const userSessionsOf = (sessions: readonly { readonly name: string; readonly user?: string }[]): ReadonlyMap<string, string> =>
  new Map(sessions.flatMap((one): ReadonlyArray<readonly [string, string]> => (one.user === undefined ? [] : [[one.name, one.user]])))

/** Names a note may be of: the ticket sessions of this machine, or null where the writer is the harness itself and any name is its own. */
export type NoteNames = ReadonlySet<string> | null

const isNameOf = (name: unknown, names: NoteNames): name is string => typeof name === 'string' && NOTE_NAME.test(name) && (names === null || names.has(name))

type ShellNote = { readonly sessionId: string; readonly name: string; readonly pid: number | null; readonly run: { readonly since: string; readonly command: string } }
type RefusalNote = { readonly sessionId: string; readonly name: string; readonly pid: number | null; readonly at: string; readonly login: string }

const isPid = (pid: unknown): boolean => pid === null || (typeof pid === 'number' && Number.isInteger(pid) && pid > 0)

/** Whether a note of a shell call is the harness's shape and of a session in `names`. */
export const isSoundShellNote = (note: ShellNote, names: NoteNames): boolean =>
  isNameOf(note.name, names) && note.sessionId.length <= ID_MAX && isPid(note.pid) && isNoteTime(note.run.since) && PROGRAM.test(note.run.command)

/** Whether a note of a refused login is the harness's shape and of a session in `names`. */
export const isSoundRefusalNote = (note: RefusalNote, names: NoteNames): boolean =>
  isNameOf(note.name, names) && note.sessionId.length <= ID_MAX && isPid(note.pid) && isNoteTime(note.at) && isCleanLogin(note.login)

/** One note for each name, the latest by `timeOf`: a session has one wait and one refusal at a time, and one writer may not fill the room of the others. */
export function latestPerName<T extends { readonly name: string }>(notes: readonly T[], timeOf: (note: T) => string): readonly T[] {
  const latest = new Map<string, T>()
  for (const note of notes) {
    const before = latest.get(note.name)
    if (before === undefined || Date.parse(timeOf(note)) >= Date.parse(timeOf(before))) latest.set(note.name, note)
  }
  return [...latest.values()]
}
