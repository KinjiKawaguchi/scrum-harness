import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readBounded, readJson, writeJson, type Paths } from '../store.ts'
import { MAX_DELIVERY_CHARACTERS } from './deliver.ts'
import { talkWithOf } from './target.ts'

/**
 * The part of the delivery of messages that a member's session of the team's operating-system user takes. That user writes nothing in the harness's stores, so the
 * harness's user (talk/drop-serve.ts) checks each message, keeps its record, and leaves the frame to print in `drop/inbox/<target>/`, a folder only it can write; the
 * session's hook prints what it finds there. What the hook writes goes in the folders that are its own: `sessions` (that it is there, and when it last took a frame),
 * `shown` (one file for each frame it took: made with an exclusive create, so two hooks that run together cannot both print one frame), and `replies` (what it said last).
 */

/** The longest a frame file or a reply file is read. A frame holds at most 8,000 characters and a reply 4,000 before they are made fit; this leaves room for the encoding. */
export const DROP_MESSAGE_FILE_MAX = 64 * 1024

/** What a frame file holds: the text to print, and when it stops being worth printing. */
export type StagedFrame = { readonly frame: string; readonly expiresAt: string }

/** The note a session leaves of itself, for the harness's user to read. `takenAt` is when its hook last took a frame; none when it has taken none. */
export type SessionNote = { readonly sessionId: string; readonly at: string; readonly takenAt?: string }

/** What a session said last, at its last `Stop`. */
export type ReplyNote = { readonly text: string; readonly at: string }

/** How much of what the session said last is kept (UTF-8 takes up to four bytes a character, and a file is read to `DROP_MESSAGE_FILE_MAX`). */
const REPLY_KEPT_CHARACTERS = 12_000

const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/
export const isSessionId = (value: unknown): value is string => typeof value === 'string' && SESSION_ID.test(value)
const isTime = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value))

/** The note of a session as the harness's user takes it from a file, or null when it is not one. */
export function sessionNoteOf(raw: unknown): SessionNote | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { sessionId, at, takenAt } = raw as Record<string, unknown>
  if (!isSessionId(sessionId) || !isTime(at) || (takenAt !== undefined && !isTime(takenAt))) return null
  return { sessionId, at, ...(takenAt === undefined ? {} : { takenAt }) }
}

export function replyNoteOf(raw: unknown): ReplyNote | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { text, at } = raw as Record<string, unknown>
  return typeof text === 'string' && isTime(at) ? { text, at } : null
}

function frameOf(raw: unknown): StagedFrame | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { frame, expiresAt } = raw as Record<string, unknown>
  return typeof frame === 'string' && frame !== '' && isTime(expiresAt) ? { frame, expiresAt } : null
}

/** The folder of a member's frames and the name that member's notes go by: the same word a message to the member is addressed with, which is a safe file name. */
const targetOf = (member: string): string => talkWithOf(member)

/** The note this session left before, or null when there is none or it is another session's. */
export function ownSessionNote(p: Paths, member: string, sessionId: string): SessionNote | null {
  const note = sessionNoteOf(readJson<unknown>(join(p.dropSessions, `${targetOf(member)}.json`), null))
  return note !== null && note.sessionId === sessionId ? note : null
}

/**
 * Tells the harness's user that this session is there. `takenAt` is when its hook last took a frame: given when it does, and else kept from the note it left before
 * (a note is rewritten at every event). The caller catches what fails.
 */
export function noteDropSession(p: Paths, member: string, sessionId: string, now: Date, takenAt?: Date): void {
  if (!isSessionId(sessionId)) return
  const kept = takenAt?.toISOString() ?? ownSessionNote(p, member, sessionId)?.takenAt
  const note: SessionNote = { sessionId, at: now.toISOString(), ...(kept === undefined ? {} : { takenAt: kept }) }
  writeJson(join(p.dropSessions, `${targetOf(member)}.json`), note)
}

/** The file's content when it is a plain file with one name that the folder's owner made (not this user), as its text; null otherwise. */
function readOfFolderOwner(path: string, folderUid: number, ownUid: number | undefined): string | null {
  let descriptor: number | null = null
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(descriptor)
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== folderUid || stat.uid === ownUid) return null
    return readBounded(descriptor, DROP_MESSAGE_FILE_MAX)
  } catch {
    return null
  } finally {
    if (descriptor !== null) closeSync(descriptor)
  }
}

/** Makes the file that says a frame was taken; false when it is there already (another hook took it, or this one did before). */
function claim(shownPath: string): boolean {
  try {
    closeSync(openSync(shownPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o640))
    return true
  } catch {
    return false
  }
}

/**
 * The frames to print for a member now, oldest first, or null when there are none. A frame is one file of the member's folder in `drop/inbox`, which must be a plain
 * file with one name of the harness's user (the owner of the folder, which is not this user); one past its time, or already taken, or not in the form, is passed over.
 * It is claimed with an exclusive create before it is returned, so it is printed once. About `MAX_DELIVERY_CHARACTERS` is returned at a time; the rest waits.
 * The time of the take is noted before the claim, so that a reply is never read as the reply to a frame that was not yet printed.
 */
export function takeDropFrames(p: Paths, member: string, sessionId: string, now: Date, ownUid: number | undefined = process.getuid?.()): string | null {
  const target = targetOf(member)
  const folder = join(p.dropInbox, target)
  let names: readonly string[]
  let folderUid: number
  try {
    const stat = lstatSync(folder)
    if (!stat.isDirectory() || stat.uid === ownUid) return null
    folderUid = stat.uid
    names = readdirSync(folder).filter((name) => /^[0-9TZ.:-]{10,40}-[a-f0-9]{8,32}\.json$/.test(name)).toSorted()
  } catch {
    return null
  }
  const frames: { readonly name: string; readonly frame: string }[] = []
  let used = 0
  for (const name of names) {
    if (lstatOrNull(join(p.dropShown, `${target}--${name}`)) !== null) continue
    const text = readOfFolderOwner(join(folder, name), folderUid, ownUid)
    const staged = text === null ? null : frameOf(parseOrNull(text))
    if (staged === null || Date.parse(staged.expiresAt) <= now.getTime()) continue
    if (frames.length > 0 && used + staged.frame.length > MAX_DELIVERY_CHARACTERS) break
    frames.push({ name, frame: staged.frame })
    used += staged.frame.length
  }
  if (frames.length === 0) return null
  noteDropSession(p, member, sessionId, now, now)
  const taken = frames.filter(({ name }) => claim(join(p.dropShown, `${target}--${name}`)))
  return taken.length === 0 ? null : taken.map(({ frame }) => frame).join('\n\n')
}

function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

function parseOrNull(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Keeps what the session said last, for the harness's user to take as the reply to the messages it was given. */
export function writeDropReply(p: Paths, sessionId: string, text: string, now: Date): void {
  if (!isSessionId(sessionId) || text.trim() === '') return
  // Only the start is kept (the reply is cut at 4,000 characters, from its start, by the one who takes it), and a file the reader refuses for its length would be no reply at all.
  writeJson(join(p.dropReplies, `${sessionId}.json`), { text: text.slice(0, REPLY_KEPT_CHARACTERS), at: now.toISOString() } satisfies ReplyNote)
}
