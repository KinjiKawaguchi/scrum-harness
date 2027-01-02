import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import type { AgentRecordReader } from '../ports/index.ts'
import { specOf } from '../members/plan.ts'
import { readMemberUsers, type MemberUser } from '../members/user-members.ts'
import { logError, readDropJson, readTeamUid, removeDropEntry, writeJson, type Paths } from '../store.ts'
import { deliverFor } from './agent-deliver.ts'
import { replyNoteOf, sessionNoteOf, type SessionNote, type StagedFrame } from './drop-session.ts'
import { filesIn } from '../team/drop-folder.ts'
import { captureReply } from './reply.ts'
import { talkTargets } from './target.ts'

/**
 * The harness's user's side of the delivery of messages to a member's session that runs as the team's operating-system user (see talk/drop-session.ts for the session's
 * side). A session says that it is there in `drop/sessions`; for each such member this takes the reply the session gave to the frames it took, and then checks and takes
 * the member's queued messages as a hook would (talk/agent-deliver.ts: the signature, the time, the node's word for an agent's message, the record and the feed all stay
 * here) and leaves the frames in `drop/inbox/<target>/` for the session to print. A message is `delivered` when its frame is left there: the session prints it at its
 * next hook, and one that ends before then never prints it, as with a process that dies between the lock and the print.
 *
 * At most one frame file waits in a member's folder: the next messages are taken only when the session has taken it, so that a reply is never the reply to a frame the
 * session has not printed. A reply is taken only when the session's last `Stop` is after its last take and nothing waits.
 */

/** A session that left no note for this long is not given a frame (its hooks have not run: it is over, or idle for a day). */
const SESSION_LIVE_MS = 12 * 60 * 60_000
/** How long a frame left in the inbox stays worth printing. */
const FRAME_LIFE_MS = 60 * 60_000
/** At most this many notes of no served member are removed in one run. */
const MOST_REMOVED = 200

function listOf(folder: string): readonly string[] {
  try {
    return readdirSync(folder)
  } catch {
    return []
  }
}

/** The names in a member's folder of the frames the session has not taken (there is no file of its own in `shown` for them). */
function waitingFrames(p: Paths, target: string): readonly string[] {
  return listOf(join(p.dropInbox, target)).filter((name) => name.endsWith('.json') && !existsSync(join(p.dropShown, `${target}--${name}`)))
}

/** Leaves one frame for the member's session; its time is its own, so a frame of an old take is not printed late. */
function leaveFrame(p: Paths, target: string, frame: string, now: Date): void {
  const folder = join(p.dropInbox, target)
  mkdirSync(folder, { recursive: true, mode: 0o750 })
  const name = `${now.toISOString().replaceAll(':', '-')}-${randomBytes(6).toString('hex')}.json`
  writeJson(join(folder, name), { frame, expiresAt: new Date(now.getTime() + FRAME_LIFE_MS).toISOString() } satisfies StagedFrame)
}

/** Takes away the frames past their time (a frame nobody took must not keep the next one from being left) and the files in `shown` that no frame is left for; the harness's user owns both folders' places, so only it can. */
function sweep(p: Paths, now: Date): void {
  const staleBefore = now.getTime() - FRAME_LIFE_MS
  for (const target of listOf(p.dropInbox)) {
    for (const name of listOf(join(p.dropInbox, target))) {
      const stamp = Date.parse(name.slice(0, 24).replace(/T(\d\d)-(\d\d)-/, 'T$1:$2:'))
      if (!Number.isNaN(stamp) && stamp < staleBefore) rmSync(join(p.dropInbox, target, name), { force: true })
    }
  }
  for (const name of listOf(p.dropShown)) {
    const [target, file] = name.split('--')
    if (target !== undefined && file !== undefined && !existsSync(join(p.dropInbox, target, file))) rmSync(join(p.dropShown, name), { force: true })
  }
}

/**
 * The members whose notes are used: the record says that the harness started the member as a user, and the configuration says the same user now. A record that the configuration
 * no longer agrees with (the user was taken out, or changed, and the member not started again) is left unused, whatever started the member since.
 */
function servedMembers(config: Config, record: readonly MemberUser[]): readonly string[] {
  return record.filter((member) => specOf(config, member.name).user === member.user).map((member) => member.name)
}

type One = { readonly p: Paths; readonly config: Config; readonly now: Date; readonly records: AgentRecordReader | null; readonly teamUid: number | undefined; readonly ownUid: number | undefined }

/** What the session said at its last `Stop`, when that was after it last took a frame; null when it has said nothing since (a reply read earlier answers no frame it took). */
function replyAfterTake(one: One, session: SessionNote): string | null {
  if (session.takenAt === undefined) return null
  const note = replyNoteOf(readDropJson<unknown>(join(one.p.dropReplies, `${session.sessionId}.json`), null, one.ownUid, undefined, one.teamUid))
  return note !== null && Date.parse(note.at) >= Date.parse(session.takenAt) ? note.text : null
}

/**
 * One member: the reply to what its session has taken, then the next messages. The reply is asked for only when there is one that was said after the take, since the
 * taking of a reply spends the turn of the messages it answers whatever the text is.
 */
function serveMember(one: One, target: string, participant: string, session: SessionNote): void {
  const { p, config, now } = one
  const isIdle = waitingFrames(p, target).length === 0
  const reply = isIdle ? replyAfterTake(one, session) : null
  if (reply !== null) captureReply(p.talk, config, participant, session.sessionId, now, () => reply)
  if (!isIdle || now.getTime() - Date.parse(session.at) > SESSION_LIVE_MS) return
  const frames = deliverFor(p.talk, config, participant, now, session.sessionId, one.records)
  if (frames !== null) leaveFrame(p, target, frames, now)
}

/**
 * Serves every member that the harness started as the team's user (members/user-members.ts) whose session has left a note in `drop/sessions`. Never fails: one member's trouble is logged and does not keep the next from being
 * served. Only a team with messages on has targets, so a team without them does nothing. `ownUid` is the harness's user, whose files are not taken for the session's (a test gives another).
 */
export function serveDropSessions(p: Paths, config: Config, now: Date, records: AgentRecordReader | null, ownUid: number | undefined = process.getuid?.()): void {
  if (!existsSync(p.dropSessions)) return
  const one: One = { p, config, now, records, teamUid: readTeamUid(p.dropTeamUid), ownUid }
  // A note is used only for a member that the harness started as the team's user. Their notes are read by name, so that however many others there are, none of theirs waits.
  const users = new Set(servedMembers(config, readMemberUsers(p.memberUsers)))
  const served = [...talkTargets(config)].filter(([, participant]) => users.has(participant))
  for (const [target, participant] of served) {
    const session = sessionNoteOf(readDropJson<unknown>(join(p.dropSessions, `${target}.json`), null, one.ownUid, undefined, one.teamUid))
    if (session === null) continue
    try {
      serveMember(one, target, participant, session)
    } catch (error) {
      logError(p, 'talk drop', error)
    }
  }
  // A note for any other is not used, and is removed.
  const kept = new Set(served.map(([target]) => `${target}.json`))
  for (const file of filesIn(p.dropSessions).filter((name) => !kept.has(name)).slice(0, MOST_REMOVED)) removeDropEntry(join(p.dropSessions, file))
  try {
    sweep(p, now)
  } catch (error) {
    logError(p, 'talk drop sweep', error)
  }
}
