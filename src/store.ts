import { appendFileSync, chmodSync, closeSync, existsSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { stateDir } from './config.ts'
import { VIEW_MARKER } from './view/marker.ts'

export type Paths = ReturnType<typeof paths>

/** The folders that hold what sessions of another account report, below one drop folder. */
export function dropFolders(drop: string) {
  return {
    /** Where the sessions of a team's operating-system user report: the harness's own user writes nothing here and reads it as data (see store.ts `readDropJson`) */
    dropDir: drop,
    dropShellRuns: join(drop, 'shell-runs'),
    dropAuthRefusals: join(drop, 'auth-refusals'),
    /** The user id of the team's operating-system user, written by the setup script: a note in a drop folder counts only when that user's account wrote it */
    dropTeamUid: join(drop, 'team-uid'),
    /** What a member's session of the team's user leaves for the harness's user (`sessions`: that it is there; `shown`: the frames it took; `replies`: what it said last), and what the harness's user leaves for it (`inbox`: the frames of messages, in a folder only the harness's user can write; see talk/drop-session.ts) */
    dropSessions: join(drop, 'sessions'),
    dropShown: join(drop, 'shown'),
    dropReplies: join(drop, 'replies'),
    dropInbox: join(drop, 'inbox'),
  }
}

/** Locations inside the state directory (~/.claude/scrum). */
export function paths(dir: string = stateDir(), drop: string | undefined = process.env.SCRUM_DROP_DIR) {
  // A session that runs as another operating-system user (see tickets/machines.ts) writes what its hooks report under `drop` and nowhere else of the state directory.
  const dropped = (...parts: readonly string[]): string => join(drop ?? dir, ...(drop === undefined ? ['cache'] : []), ...parts)
  return {
    dir,
    ...dropFolders(join(dir, 'drop')),
    /** Whether this process runs as the team's operating-system user, which writes only into the drop folders and not into the harness's stores */
    isDropUser: drop !== undefined,
    snapshot: join(dir, 'cache', 'board.json'),
    /** A copy of the board copy from the last successful re-fetch. Only the re-fetch writes it (it does not change even when a hook or dispatch corrects Status and rewrites board.json) */
    fetchedSnapshot: join(dir, 'cache', 'board-fetched.json'),
    refreshLock: join(dir, 'cache', 'refresh.lock'),
    /** The lock of the reading for the notices, and what that reading keeps between two runs (the tags, the last pull requests, the time of the last read) */
    noticeLock: join(dir, 'cache', 'notices.lock'),
    noticeState: join(dir, 'cache', 'notices.json'),
    /** Patterns that decide whether bin/scrum starts node (line 1: after a tool, line 2: before a write). Built from the config */
    shellPatterns: join(dir, 'cache', 'shell-patterns'),
    /** The time a re-fetch was last attempted. Even if failures continue, it is attempted once per refreshSeconds */
    refreshAttempt: join(dir, 'cache', 'refresh-attempt.json'),
    /** Why the last refresh failed, kept until one works (see board/refresh-failure.ts) */
    refreshFailure: join(dir, 'cache', 'refresh-failure.json'),
    /** How the last refresh got the board (read, shared with another team, or on its own) and what it cost in GraphQL points (see board/shared.ts) */
    graphqlCost: join(dir, 'cache', 'graphql-cost.json'),
    /** What reading the agents' transcripts left behind (see usage/index-store.ts). Delete it to count again from scratch */
    usageIndex: join(dir, 'cache', 'usage-index.json'),
    /** A lock held while the transcripts are read, so that two readers do not count the same lines */
    usageLock: join(dir, 'cache', 'usage-index.lock'),
    /** What the team did in the last 24 hours, one event per line (see activity/log.ts) */
    activityLog: join(dir, 'cache', 'activity.jsonl'),
    /** When items reached done, as the refresh saw it (see agency-runtime/done-at.ts) */
    doneTimes: join(dir, 'cache', 'done-at.json'),
    /** Members that did not show a sign of life after their start and retries (see members/start-failures.ts) */
    startFailures: join(dir, 'cache', 'member-start-failed.json'),
    /** The account each member started on, or why its start was refused (see members/funding.ts) */
    memberSources: join(dir, 'cache', 'member-source.json'),
    /** The ids of the proofs of the node that were taken, one empty file each, kept for as long as a proof can still pass (see agency-runtime/node-proof.ts) */
    nodeProofIds: join(dir, 'cache', 'node-proof-ids'),
    /** When the last call that changes work was taken without a proof of the node, and how many were (the mode `warn`) */
    nodeProofUnsigned: join(dir, 'cache', 'node-proof-unsigned.json'),
    /** The latest figures of the KPIs the team's plan aims at, as the last `view` call that carried them handed them (see agency-runtime/figures.ts) */
    kpiFigures: join(dir, 'cache', 'kpi-figures.json'),
    /** The teams below this team's unit that the node last said need members, as the last `view` call handed them (see agency-runtime/needs-members.ts) */
    needsBelow: join(dir, 'cache', 'needs-below.json'),
    /** The tickets that live agents of the org's other teams hold, as the last `view` call handed them (see agency-runtime/tickets-elsewhere.ts) */
    ticketsElsewhere: join(dir, 'cache', 'tickets-elsewhere.json'),
    /** The members the harness started as the team's operating-system user, and as which user (see members/user-members.ts) */
    memberUsers: join(dir, 'cache', 'member-users.json'),
    /** The login directories of the node's funding sources (see members/funding-dirs.ts) */
    fundingDirs: join(dir, 'cache', 'funding-dirs.json'),
    /** When a move of each member was last tried (see members/move.ts) */
    memberMoves: join(dir, 'cache', 'member-moved.json'),
    /** The members left on a source past its threshold, and since when (see members/over-threshold.ts) */
    memberOver: join(dir, 'cache', 'member-over-threshold.json'),
    /** The idle stretch each Codex member was last told to go on in (see members/continue.ts) */
    memberContinued: join(dir, 'cache', 'member-continued.json'),
    /** The members whose window shows that they are stuck, and the windows being watched for it (see members/stuck.ts) */
    memberStuck: join(dir, 'cache', 'member-stuck.json'),
    memberBackground: join(dir, 'cache', 'member-background.json'),
    ticketSessions: join(dir, 'cache', 'ticket-sessions.json'),
    /** The ticket sessions whose window is being opened and that are not in the record yet, for the copy another account judges from (see view/) */
    ticketStarting: join(dir, 'cache', 'ticket-starting.json'),
    /** When the copy the session account judges from was last written, and the last writing that failed (view/health.ts) */
    viewWritten: join(dir, 'cache', 'view-written.json'),
    viewFailed: join(dir, 'cache', 'view-failed.json'),
    /** The file by which root says that tool calls of this machine are judged from a copy, and where it is: always this one (see view/location.ts) */
    viewMarker: VIEW_MARKER,
    ticketOrphans: join(dir, 'cache', 'ticket-orphans.json'),
    ticketCapacity: join(dir, 'cache', 'ticket-capacity.json'),
    ticketDispatch: join(dir, 'cache', 'ticket-dispatch.json'),
    dispatchRefused: join(dir, 'cache', 'dispatch-refused.json'),
    /** What other machines last said of the ticket sessions that run there, one file for each machine (see tickets/remote-report.ts) */
    remoteTicketSessions: join(dir, 'cache', 'remote-ticket-sessions'),
    /** The members the lead keeps idle on purpose (see members/standby.ts) */
    memberStandby: join(dir, 'cache', 'member-standby.json'),
    freeze: join(dir, 'cache', 'freeze.json'),
    requestsTold: join(dir, 'cache', 'requests-told.json'),
    /** What the node last said of the team's weekly budget (see budget/record.ts) */
    budget: join(dir, 'cache', 'budget.json'),
    /** The week the owner was last asked about the weekly budget (see budget/ask.ts) */
    budgetAsked: join(dir, 'cache', 'budget-asked.json'),
    /** The keys granted to agents on the node, as the node last listed them (see tickets/grants.ts) */
    agentGrants: join(dir, 'cache', 'agent-grants.json'),
    /** What the last refresh found of the watched main branches (see mainwatch/refresh.ts) */
    mainChecks: join(dir, 'cache', 'main-checks.json'),
    /** The pull requests that wait for the reader's PASS, as the last refresh found them (see readergate/record.ts) */
    readerGate: join(dir, 'cache', 'reader-gate.json'),
    passPosts: join(dir, 'cache', 'pass-posts.jsonl'),
    otherTeams: join(dir, 'cache', 'other-teams.json'),
    otherTold: join(dir, 'cache', 'other-told.json'),
    ticketTold: join(dir, 'cache', 'ticket-told.json'),
    /** The sessions whose login was refused and have not worked since, one file per session (see team/auth-refusal.ts) */
    authRefusals: dropped('auth-refusals'),
    /** The shell commands each session is still waiting for, one file per session (see team/shell-wait.ts) */
    shellRuns: dropped('shell-runs'),
    /** What each session's hooks have told the node of its timeline, and what it has not taken yet, one file per session (see timeline/) */
    timeline: dropped('timeline'),
    /** When the team's lead began to wait at a permission prompt, and whether the lead above was told of it (see team/lead-wait.ts) */
    leadWait: join(dir, 'cache', 'lead-wait.json'),
    readySince: join(dir, 'cache', 'ready-since.json'),
    blockedByUnread: join(dir, 'cache', 'blocked-by-unread.json'),
    heartbeats: join(dir, 'team'),
    /** Each session's state changes, one per line, for the time a member was busy or idle (see team/state-log.ts) */
    memberStates: join(dir, 'log', 'member-states.jsonl'),
    /** The member whose session opened each pull request, one per line (see team/pr-authors.ts) */
    prAuthors: join(dir, 'log', 'pr-authors.jsonl'),
    /** The messages the owner wrote to the team's agents, and what became of them (see talk/store.ts). Only the node's user reads it */
    talk: join(dir, 'talk'),
    /** The mailboxes of the notices that tell a member its pull request lost the handoff label, one directory for each member (see notices/mailbox.ts) */
    notices: join(dir, 'notices'),
    /** What each write an agent made through the node was answered, by its `writeId` (see agency-runtime/write-id.ts). Only the harness's user reads it */
    writes: join(dir, 'writes'),
    identity: drop === undefined ? join(dir, 'identity') : join(drop, 'identity'),
    /** Folders outside the state directory that the guard keeps from the team's agents as it keeps the stores: none but for a team judged from a copy (hooks/from-copy.ts) */
    keptBesides: [] as readonly string[],
    acks: join(dir, 'acks.json'),
    notified: join(dir, 'notify', 'notified.json'),
    blocked: join(dir, 'notify', 'blocked.json'),
    /** A marker placed by the watch process. It tells bin/scrum that there is a finding not yet notified while the TechLead is working */
    pending: join(dir, 'notify', 'pending'),
    watchLock: join(dir, 'watch.lock'),
    events: join(dir, 'log', 'events.jsonl'),
    /** The checkpoint records (one checkpoint per line) */
    checkpoints: join(dir, 'log', 'checkpoints.jsonl'),
    /** The record of the points and the checkpoints actually taken for finished issues (one per line) */
    completions: join(dir, 'log', 'completions.jsonl'),
    checkpointLock: join(dir, 'cache', 'checkpoint.lock'),
    errors: join(dir, 'log', 'errors.log'),
    metricsState: join(dir, 'log', 'metrics-state.json'),
    /** The record of work handed to free members (one per line) */
    dispatches: join(dir, 'log', 'dispatches.jsonl'),
    /** A lock held while deciding and writing the work to hand over. So that the same issue is not handed to two people */
    dispatchLock: join(dir, 'cache', 'dispatch.lock'),
    /** Per member and per issue, the work marker last seen and the time the marker changed. No nudge while progressing, and so that A-NUDGE-IGNORED judges by the same marker as the nudge */
    dispatchSeen: join(dir, 'cache', 'dispatch-seen.json'),
    /** The time a hand-over failed. Even if failures continue, it is attempted once every few minutes */
    dispatchFailure: join(dir, 'cache', 'dispatch-failure.json'),
    /** The last time PRs were lined up in issue bodies. Even if failures continue, it is attempted once per interval */
    linksState: join(dir, 'cache', 'links-state.json'),
    /** A lock held while lining up PRs in issue bodies */
    linksLock: join(dir, 'cache', 'links.lock'),
    /** The original body just before an issue's body is rewritten (one per line). Kept so that a person's edit can be restored */
    linksBefore: join(dir, 'log', 'links-before.jsonl'),
    /** The state of stall detection (Epics with nobody working, members with no issue to hand over, fingerprints of notifications shown) */
    alertsState: join(dir, 'cache', 'alerts-state.json'),
    /** A lock held while reading, correcting, and writing the detection state. So that watch processes do not notify twice */
    alertsLock: join(dir, 'cache', 'alerts.lock'),
    /** The lock of each member's watch process */
    /** A lock held while a ticket session's worktree is looked for and made, so that two starts of the same ticket do not both find it missing */
    ticketStartLock: (name: string) => join(dir, 'cache', 'ticket-start', `${name}.lock`),
    memberWatchLock: (name: string) => join(dir, 'cache', `dispatch-watch-${name}.lock`),
  }
}

/** A record that is there and cannot be read: what would be written in its place would replace what it holds. The message names the file and nothing of what is in it. */
export class UnreadableState extends Error {
  constructor(path: string) {
    super(`${path} cannot be read, so it is left as it is: repair it, or move it away to start the record empty, and run the command again`)
  }
}

/**
 * The record at `path`, from one read: undefined only when the file is not there. One that is there and cannot be read, or that `isRecord` does not know, throws,
 * since what would be written in its place would replace what it holds.
 */
export function readRecord<T>(path: string, isRecord: (value: unknown) => value is T): T | undefined {
  let value: unknown
  try {
    value = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new UnreadableState(path)
  }
  if (!isRecord(value)) throw new UnreadableState(path)
  return value
}

const isList = (value: unknown): value is readonly unknown[] => Array.isArray(value)

/** The list of a record that is read to be written back: empty only when the file is not there. */
export const readRecords = <T>(path: string): readonly T[] => (readRecord(path, isList) ?? []) as readonly T[]

/** For what is only shown or judged by, and for what is made again when it is lost. A record that is written back is read with `readRecords`. */
export function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

/** The most a file of a drop folder may hold: what a session reports is short. */
export const DROP_FILE_MAX = 64 * 1024

/**
 * The text of an open file, at most `max` bytes of it: one byte more is asked for, so a file that grew after it was measured (or one that is longer than said) is
 * told by a buffer that fills. null when it does.
 */
export function readBounded(descriptor: number, max: number): string | null {
  const buffer = Buffer.alloc(max + 1)
  let length = 0
  while (length < buffer.length) {
    const count = readSync(descriptor, buffer, length, buffer.length - length, null)
    if (count === 0) return buffer.toString('utf8', 0, length)
    length += count
  }
  return null
}

/**
 * Reads JSON that a session of another user left in a drop folder, as data and nothing else: the file is opened without following a link and without waiting
 * (a pipe that no one writes would hold the reader), and it must be a plain file with one name (a second name is a hard link, which can be to a file of the
 * harness user's), not the harness user's own, and no longer than `DROP_FILE_MAX` as read. `fallback` when it is none of that or is not JSON.
 * `teamUid`, when it is known, is the only user whose files are taken: the account that the setup made for the team, so that what another account left in the folder (the team's
 * state moved from one user to another, a file of a former user) is not taken for it. `ownUid` is the user whose files are not taken; a test gives one that no file has to set a check apart from the rest. `afterMeasured` is called between the
 * measuring of the file and its reading, which is where the user can make the file longer; a test does that there.
 * The checks of the kind and of the size at the measuring give the same result as the bounded read for a folder, a pipe and a long file, and are kept as the plain
 * statement of what is taken.
 */
export function readDropJson<T>(path: string, fallback: T, ownUid: number | undefined = process.getuid?.(), afterMeasured: (descriptor: number) => void = () => undefined, teamUid?: number): T {
  let descriptor: number | null = null
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(descriptor)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > DROP_FILE_MAX || stat.uid === ownUid || (teamUid !== undefined && stat.uid !== teamUid)) return fallback
    afterMeasured(descriptor)
    const text = readBounded(descriptor, DROP_FILE_MAX)
    return text === null ? fallback : (JSON.parse(text) as T)
  } catch {
    return fallback
  } finally {
    if (descriptor !== null) closeSync(descriptor)
  }
}

/**
 * JSON from a file that only the harness's user is to have made, and that decides something: opened without following a link and checked on the descriptor (a plain file
 * with one name, owned by `owner`, no longer than `max` as read), else `fallback`. `owner` is the harness's user; a test gives another.
 */
export function readOwnJson<T>(path: string, fallback: T, max: number, owner: number | undefined = process.getuid?.()): T {
  let descriptor: number | null = null
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(descriptor)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > max || (owner !== undefined && stat.uid !== owner)) return fallback
    const text = readBounded(descriptor, max)
    return text === null ? fallback : (JSON.parse(text) as T)
  } catch {
    return fallback
  } finally {
    if (descriptor !== null) closeSync(descriptor)
  }
}

/** `readOwnJson` for a list that is written back: empty only when there is no name at `path`. A link, or a file that `readOwnJson` does not take, is left as it is. */
export function readOwnRecords<T>(path: string, max: number, owner: number | undefined = process.getuid?.()): readonly T[] {
  const held = readOwnJson<unknown>(path, null, max, owner)
  if (Array.isArray(held)) return held as readonly T[]
  if (held === null && lstatSync(path, { throwIfNoEntry: false }) === undefined) return []
  throw new UnreadableState(path)
}

/**
 * The user id the setup script wrote for the team's user, or undefined when there is none (a state folder set up before it was written) or it is not a number. The file
 * is the harness user's: it is opened without following a link and checked on the descriptor, so a link, a folder, a file of another owner and one with a second name
 * are none (`owner` is the user it must belong to; a test gives another).
 */
export function readTeamUid(path: string, owner: number | undefined = process.getuid?.()): number | undefined {
  let descriptor: number | null = null
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(descriptor)
    if (!stat.isFile() || stat.nlink !== 1 || (owner !== undefined && stat.uid !== owner)) return undefined
    const text = readBounded(descriptor, 64)?.trim()
    return text !== undefined && /^[0-9]{1,10}$/.test(text) ? Number(text) : undefined
  } catch {
    return undefined
  } finally {
    if (descriptor !== null) closeSync(descriptor)
  }
}

/** Removes a name from a drop folder, a plain file or a link and nothing below it (a folder put there stays), and never fails: a session can put anything there. */
export function removeDropEntry(path: string): void {
  try {
    unlinkSync(path)
  } catch {
    // A folder, or a name that is gone: left as it is.
  }
}

export function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** Writes to a temporary file and then replaces, so that a reader does not see a half-written file. */
/**
 * The mode of a file the harness makes in its state folder, whatever the umask of the process says: the owner writes it and the group of the folder reads it. The
 * setup script makes the state folder's group the team's operating-system user's (with the group bit set on the folder, so a file made in it has that group),
 * which is how that user reads the records its hook needs. The folder closes it to everyone else.
 */
const STATE_FILE_MODE = 0o640

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`)
  // A mode given to the write is cut by the umask; setting it after is not.
  chmodSync(tmp, STATE_FILE_MODE)
  renameSync(tmp, path)
}

export function appendLine(path: string, line: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const isNew = !existsSync(path)
  appendFileSync(path, `${line}\n`)
  if (isNew) chmodSync(path, STATE_FILE_MODE)
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Puts `text` at `path` in one step that does not follow a link: it is written to a new file of an unpredictable name (opened with `wx`, so an existing file or
 * link of that name is never used), then renamed over the path, which replaces a link there and does not write through it.
 */
export function replaceFile(path: string, text: string): void {
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 })
  try {
    renameSync(tmp, path)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

/** Whether a process of this user runs: a lock only ever names a pid of the user's own process, so one that the system will not let us signal (`EPERM`) is another account's. */
function isOwnPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Whether a process that is alive holds the lock at `path`; nothing is taken or changed. */
export function isLockHeld(path: string): boolean {
  const owner = holderOf(path)
  return Number.isInteger(owner) && owner > 0 && isOwnPidAlive(owner)
}

/** What `tryLock` asks of the process it runs in: whose pid it writes, and how it tells a process of this user from one that is gone. A test plays two processes with them. */
export type LockSelf = {
  readonly pid?: number
  readonly isAlive?: (pid: number) => boolean
  /** Called at moments of a takeover, so that a test can make another process act just there: `found` (a guard was seen to be old), `moved` (it was moved aside), `guarded` (this process has the guard) and `reread` (it has read the lock again under the guard) */
  readonly onStep?: (step: 'found' | 'moved' | 'guarded' | 'reread', guard: string) => void
  /** A lock that was taken this long ago is taken over although a process runs under its number. Only for a lock whose work says before each write whether it still holds it (`holdsLock`) */
  readonly staleAfterMs?: number
}

function isOlderThan(path: string, age: number | undefined): boolean {
  if (age === undefined) return false
  try {
    return Date.now() - lstatSync(path).mtimeMs > age
  } catch {
    return false
  }
}

/** A takeover guard older than this was left by a process that died inside the takeover. */
const STALE_GUARD_MS = 5_000

/** Whether anything is at the path, a link to nothing included (reading it fails the same way as for a path with nothing). */
function existsAtPath(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

const holderOf = (path: string): number => {
  try {
    return Number(readFileSync(path, 'utf8'))
  } catch {
    // A lock that cannot be read (a link to nothing, say) is not a lock held by a live process.
    return Number.NaN
  }
}

/**
 * Takes the guard that lets one process at a time take over a dead holder's lock: a file made with `wx`, holding the pid. One that exists and is fresh is another
 * process's, and this one is refused; one older than `STALE_GUARD_MS` was left by a process that died inside the takeover: it is removed, this try is refused, and the
 * next one settles it. The stale file is moved aside under a unique name before it is judged again (same file as the one that was found old), so that a guard
 * another process has made in the meantime is not taken away; if it is not the same, it is put back, which fails if yet another guard is already there.
 */
function takeGuard(guard: string, pid: number, onStep: LockSelf['onStep']): boolean {
  try {
    writeFileSync(guard, String(pid), { flag: 'wx', mode: 0o600 })
    return true
  } catch {
    // It exists, or cannot be made: see below.
  }
  try {
    const found = lstatSync(guard)
    if (Date.now() - found.mtimeMs <= STALE_GUARD_MS) return false
    onStep?.('found', guard)
    const aside = `${guard}.${randomBytes(6).toString('hex')}`
    renameSync(guard, aside)
    onStep?.('moved', guard)
    const moved = lstatSync(aside)
    // The same inode is not enough: a file made at once after another was removed can be given its number. It has to be as old as the one that was judged.
    if (moved.ino === found.ino && moved.dev === found.dev && Date.now() - moved.mtimeMs > STALE_GUARD_MS) rmSync(aside, { force: true })
    else {
      try {
        linkSync(aside, guard)
      } catch {
        // A newer guard is there already.
      }
      rmSync(aside, { force: true })
    }
  } catch {
    // It went away, or cannot be looked at: the next try settles it.
  }
  return false
}

/**
 * A lock that holds a pid. If the owner is alive, it cannot be taken. If the owner is dead, it is taken over, by one process: when a holder ends without releasing
 * the lock, every process that waits for it reads the same dead pid, and each of them would rename its own file into place and believe it held the lock. The takeover
 * is therefore guarded (`<lock>.takeover`), and under the guard the lock is read again: if another process finished its takeover first, this one is refused.
 */
export function tryLock(path: string, self: LockSelf = {}): boolean {
  const pid = self.pid ?? process.pid
  const isRunning = self.isAlive ?? isOwnPidAlive
  const isAlive = (owner: number): boolean => isRunning(owner) && !isOlderThan(path, self.staleAfterMs)
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(path, String(pid), { flag: 'wx' })
    return true
  } catch {
    const owner = holderOf(path)
    if (owner === pid) return true
    if (Number.isInteger(owner) && owner > 0 && isAlive(owner)) return false
  }
  const guard = `${path}.takeover`
  if (!takeGuard(guard, pid, self.onStep)) return false
  try {
    self.onStep?.('guarded', guard)
    if (!existsAtPath(path)) {
      // Nothing is there now: a taker before this one has taken the lock, worked and let it go. A process that polls may make it at this moment, so it is made only with `wx`.
      self.onStep?.('reread', guard)
      try {
        writeFileSync(path, String(pid), { flag: 'wx' })
        return true
      } catch {
        return false
      }
    }
    const owner = holderOf(path)
    self.onStep?.('reread', guard)
    if (owner === pid) return true
    if (Number.isInteger(owner) && owner > 0 && isAlive(owner)) return false
    replaceFile(path, String(pid))
    return true
  } finally {
    // Only the guard that holds this process's pid: one that stalled for longer than the guard lasts must not take away another taker's.
    if (holderOf(guard) === pid) rmSync(guard, { force: true })
  }
}

function pause(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

/**
 * Runs `work` while holding the lock at `path`, waiting up to `waitMs` for it (the lock of a holder that died is taken over by `tryLock`). The lock is let go
 * when `work` returns or throws. Null when the lock could not be had in time, and `work` did not run.
 */
export function withLock<T>(path: string, waitMs: number, work: () => T, self: LockSelf = {}): { readonly value: T } | null {
  const deadline = Date.now() + waitMs
  while (!tryLock(path, self)) {
    if (Date.now() >= deadline) return null
    pause(10)
  }
  try {
    return { value: work() }
  } finally {
    releaseLock(path)
  }
}

/**
 * Runs `work`, which reads a record, sends a notice and writes the record, while holding a lock of the record's own (`<record>.lock`), so that two refreshes that run at the
 * same instant do not both read the record before either has written it and so tell the same thing twice. When another process holds the lock, `work` does not run and
 * null is returned: that process is telling it, and the next refresh sees the record it wrote.
 */
export function onceUnderLock<T>(recordPath: string, work: () => T): T | null {
  const lock = `${recordPath}.lock`
  if (!tryLock(lock)) return null
  try {
    return work()
  } finally {
    releaseLock(lock)
  }
}

/** Whether the lock at `path` is this process's: one that was taken over, or let go, is not. */
export const holdsLock = (path: string): boolean => holderOf(path) === process.pid

export function releaseLock(path: string): void {
  try {
    if (holdsLock(path)) rmSync(path)
  } catch {
    // If there is no lock, does nothing
  }
}

/**
 * When an external command (gh) fails, the Error's message contains the whole long query text and the cause is cut off.
 * For a failure that has stderr, keeps the exit code and the stderr.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const { status, stderr } = error as Error & { readonly status?: unknown; readonly stderr?: unknown }
  const text = typeof stderr === 'string' ? stderr : stderr instanceof Buffer ? stderr.toString('utf8') : ''
  if (text.trim() === '') return error.message
  return `gh exited with ${typeof status === 'number' ? status : '?'}: ${text.trim().replace(/\s+/g, ' ')}${authHint(text)}`
}

/** What to do about a failure that is about sign-in, so the log says more than "403". */
function authHint(text: string): string {
  if (/SAML|single sign-on|\bSSO\b/i.test(text)) return ' (hint: authorize the token for the organization\'s SSO, with the link gh prints or in the token\'s settings, then run gh auth status --hostname <host>)'
  if (/gh auth login|not logged in|Bad credentials|HTTP 401/i.test(text)) return ' (hint: gh is not signed in to this host; run gh auth login --hostname <host>, or set `host` in the configuration)'
  return ''
}

export function logError(p: Paths, where: string, error: unknown): void {
  appendLine(p.errors, `${new Date().toISOString()} ${where}: ${describeError(error).slice(0, 1000)}`)
}
