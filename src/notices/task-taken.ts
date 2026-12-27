import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, withLock, writeJson } from '../store.ts'
import { printable } from '../talk/text-rule.ts'
import type { WorkStatus } from '../agency-runtime/bindings/WorkStatus.js'

/**
 * The notice of a task that was taken from an agent (agency#5607). One record for each change, `<state>/task-notices/<id>.json`. It is written held back before the
 * board is, and released once the board is written (or once a refresh finds that the change stopped halfway). A released line waits for its reader however long
 * that takes, and each reader is given it once.
 */

/** A task as the board says it, or said it: what `seen` carries. */
export type TaskState = { readonly status: WorkStatus; readonly assignee: string | null }

/** What a released line says of the board. `unfinished`: the decision was not completed, so what the board says may be another's work. `gone`: the task is not on the board. */
export type ReleasedState = TaskState & { readonly how?: 'unfinished' | 'gone' }

export type Reader = { readonly name: string; readonly role: 'holder' | 'newHolder' | 'lead'; readonly readAt?: string }

export type TakenNotice = {
  readonly id: string
  /** `app#42` */
  readonly ref: string
  readonly itemId: string
  readonly before: TaskState
  /** `owner` for a decision of the owner, else the participant that moved the task */
  readonly by: string
  readonly heldAt: string
  readonly released?: ReleasedState & { readonly at: string }
  readonly to: readonly Reader[]
}

/** A record that every reader has read is kept this long after its release, so that a decision sent again finds what it had begun. */
const KEEP_READ_MS = (7 * 24 * 60 + 5) * 60_000
const LOCK_WAIT_MS = 1_000
const NAME_LENGTH = 200

export const takenDirOf = (stateDir: string): string => join(stateDir, 'task-notices')
const fileOf = (dir: string, id: string): string => join(dir, `${encodeURIComponent(id)}.json`)

const isShaped = (value: unknown): value is TakenNotice => {
  const one = value as Partial<TakenNotice> | null
  return typeof one === 'object' && one !== null && typeof one.id === 'string' && typeof one.ref === 'string' && typeof one.itemId === 'string' && typeof one.before === 'object' && one.before !== null && typeof one.by === 'string' && typeof one.heldAt === 'string' && Array.isArray(one.to)
}

export function readTaken(dir: string, id: string): TakenNotice | null {
  const value = readJson<unknown>(fileOf(dir, id), null)
  return isShaped(value) ? value : null
}

export function allTaken(dir: string): readonly TakenNotice[] {
  const names = ((): readonly string[] => {
    try {
      return readdirSync(dir).filter((name) => name.endsWith('.json'))
    } catch {
      return []
    }
  })()
  return names.flatMap((name) => {
    const value = readJson<unknown>(join(dir, name), null)
    return isShaped(value) ? [value] : []
  })
}

/** Writes the record held back, in the place of one of the same id: what its readers had read was about an earlier try. */
export function holdTaken(dir: string, notice: TakenNotice): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // Under the record's lock, so that a reader who takes the earlier line does not write it back.
  const locked = withLock(`${fileOf(dir, notice.id)}.lock`, LOCK_WAIT_MS, () => writeJson(fileOf(dir, notice.id), notice))
  if (locked === null) throw new Error('the notice of this change is being read')
}

export const dropTaken = (dir: string, id: string): void => rmSync(fileOf(dir, id), { force: true })

/** Changes a record under its own lock; null when it is gone or the lock cannot be had. */
function update<T>(dir: string, id: string, work: (notice: TakenNotice) => T): T | null {
  const locked = withLock(`${fileOf(dir, id)}.lock`, LOCK_WAIT_MS, () => {
    const notice = readTaken(dir, id)
    return notice === null ? null : work(notice)
  })
  return locked === null ? null : locked.value
}

/**
 * Releases the record to its readers, with what the board says now. It may be done again (a retry after a refresh released it): the state is renewed, a reader that
 * was not on it is added, and one that was is not told a second time unless it was told that the decision was not completed and there is something else to say.
 */
export function releaseTaken(dir: string, id: string, state: ReleasedState, added: readonly Reader[], now: Date): void {
  update(dir, id, (notice) => {
    // A line that a decision was not completed may let its holder go on, so who read it is told again when there is something else to say.
    const said = notice.released
    const isNews = said?.how !== undefined && (said.how !== state.how || said.status !== state.status || said.assignee !== state.assignee)
    const earlier = isNews ? notice.to.map(({ name, role }): Reader => ({ name, role })) : notice.to
    const known = new Set(notice.to.map((reader) => reader.name))
    const to = [...earlier, ...added.filter((reader) => !known.has(reader.name))]
    writeJson(fileOf(dir, id), { ...notice, to, released: { ...state, at: now.toISOString() } } satisfies TakenNotice)
  })
}

const STATUS_WORDS: Readonly<Record<WorkStatus, string>> = { backlog: 'Backlog', next: 'Next', inProgress: 'In Progress', release: 'Release', done: 'Done' }

const inWords = (state: TaskState): string => `${STATUS_WORDS[state.status]}, ${state.assignee === null ? 'assigned to no one' : `assigned to ${printable(state.assignee, NAME_LENGTH)}`}`

/** Whether the holder still has the task in progress as before: then they are told what the board says, and not to stop. */
const isStillTheirs = (before: TaskState, now: TaskState): boolean => now.status === 'inProgress' && now.assignee === before.assignee

const CHECK_FIRST = ' Check the task on the board before you go on with it.'

const adviceFor = (role: Reader['role'], notice: TakenNotice, now: ReleasedState): string => {
  if (role === 'newHolder') return " Read the task's comments and branch before you start."
  if (role !== 'holder') return ''
  if (now.how === 'gone') return CHECK_FIRST
  if (isStillTheirs(notice.before, now)) return ''
  // A decision that was not completed may have written nothing: a holder whose name is still on the task is not told to stop.
  if (now.how === 'unfinished' && now.assignee === notice.before.assignee) return CHECK_FIRST
  return ' Stop work on it, commit what is worth keeping, push the branch, and leave a comment on the task that names the branch and what is left.'
}

/** One line of the frame. Only the task's reference, statuses, names and who decided go in: no word of the task or of the decision. */
export function takenLine(notice: TakenNotice, role: Reader['role']): string {
  const now: ReleasedState = notice.released ?? notice.before
  const name = printable(notice.by, NAME_LENGTH)
  const done = notice.by === 'owner' ? 'the owner decided it' : `${name} moved it`
  const who = now.how === undefined ? done : `${notice.by === 'owner' ? 'a decision of the owner' : `a move by ${name}`} on it was not completed`
  const state = now.how === 'gone' ? "is no longer on the team's board" : `is now ${inWords(now)}`
  return `[Task change] ${printable(notice.ref, NAME_LENGTH)} ${state} (${who}). It was ${inWords(notice.before)}.${adviceFor(role, notice, now)}`
}

const HEADER = "scrum-harness: a notice from this team's harness mailbox about a change of the board."

/** Takes the released lines that wait for `name`: the frame with one line for each, or null when nothing waits. Each is marked read. */
export function takeTaken(dir: string, name: string, now: Date): string | null {
  const waits = (notice: TakenNotice): boolean => notice.released !== undefined && notice.to.some((reader) => reader.name === name && reader.readAt === undefined)
  const lines = allTaken(dir)
    .filter(waits)
    .toSorted((a, b) => a.heldAt.localeCompare(b.heldAt) || a.id.localeCompare(b.id))
    .flatMap((found) => {
      const line = update(dir, found.id, (notice) => {
        const reader = notice.to.find((one) => one.name === name && one.readAt === undefined)
        if (reader === undefined) return null
        writeJson(fileOf(dir, notice.id), { ...notice, to: notice.to.map((one) => (one === reader ? { ...one, readAt: now.toISOString() } : one)) } satisfies TakenNotice)
        return takenLine(notice, reader.role)
      })
      return line === null ? [] : [line]
    })
  return lines.length === 0 ? null : [HEADER, ...lines].join('\n')
}

/** Removes the records that every reader has read, once no decision can be sent again. A record with a line that waits is never removed. */
export function pruneTaken(dir: string, now: Date): void {
  for (const notice of allTaken(dir)) {
    const released = notice.released
    if (released !== undefined && notice.to.every((reader) => reader.readAt !== undefined) && now.getTime() - Date.parse(released.at) > KEEP_READ_MS) dropTaken(dir, notice.id)
  }
}
