/**
 * The one place that puts the copy down. It reads the state again and replaces both files: a caller hands it no difference, so that none can be forgotten. A record
 * that cannot be read is never written as an empty one: then the copy that is there stays. The lock is held from the first read to the last write, so that the
 * writing that comes later has read the later state; while it is held no other lock is waited for, and it is taken while none is held.
 */
import { chmodSync, mkdirSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { keepsAgentsOut, type WorkPorts } from '../agency-runtime/work-ops.ts'
import type { Snapshot } from '../board/types.ts'
import { loadConfig, type Config } from '../config.ts'
import type { FundingDirs } from '../members/funding-dirs.ts'
import { namedMembers } from '../members/list.ts'
import { logError, readRecord, readRecords, UnreadableState, type Paths } from '../store.ts'
import { roleOf } from '../team/identity.ts'
import type { TicketSession } from '../tickets/sessions.ts'
import { shellPatternsText } from '../hooks/dispatch-lines.ts'
import type { Ports } from '../ports/index.ts'
import { pruneViewFiles, removeShellCopies, writeShellCopy } from './files.ts'
import { noteWriting } from './health.ts'
import { isGone, locateView, readMarker } from './location.ts'
import { withViewLock } from './lock.ts'
import { readStarting, type Starting } from './starting.ts'
import { writeBoardCopy, writeSettingsCopy } from './write.ts'

/** The folder of a team's copy is read by the group it hands its files to, and written by its owner alone. */
const FOLDER_MODE = 0o2750

export type Published =
  /** There is no copy to write: no marker, or a state folder outside the one it names */
  | { readonly kind: 'off' }
  /** The marker is there and the state folder of the team is not. Nothing is written or noted for such a team, for that would make the folder again */
  | { readonly kind: 'gone' }
  /** `note`: what M-VIEW is to say of it. Null where another writer is at the copy, whose writing brings it up to date */
  | { readonly kind: 'failed'; readonly reason: string; readonly note: string | null }
  /** `isNamed`: whether the copy that was written names a session of the team by that name */
  | { readonly kind: 'published'; readonly isNamed: (name: string) => boolean }

export type Publishing = {
  readonly p: Paths
  readonly ports: WorkPorts & Pick<Ports, 'actions'>
  readonly now: Date
  /** The sessions do not run this program yet: no file for its bin/scrum is written, and no file of another program is pruned, since those are the ones in use. */
  readonly isBeforeUse?: boolean
}

/** The tenth line of the file of patterns beside a copy: bin/scrum takes no file of another form. */
const SHELL_FORM = 'view-patterns 1'

const failed = (reason: string, note: string | null = reason): Published => ({ kind: 'failed', reason, note })

const takenOver = (): Published => failed('another writing of the copy took its lock over', null)

/** An account that cannot write the state has nowhere to report into, and what it was doing stays what it was. */
function logged(p: Paths, error: unknown): void {
  try {
    logError(p, 'view', error)
  } catch {
    // Nothing else to tell it to.
  }
}

/** An error's message can quote what was being read (that of `JSON.parse` does), so of an error the harness did not word, M-VIEW is told the file and the kind alone. */
function noteOf(error: unknown): string {
  if (error instanceof UnreadableState) return error.message
  const { code, path } = error as NodeJS.ErrnoException
  if (typeof code === 'string') return path === undefined ? code : `${code} at ${path}`
  return `an unexpected ${error instanceof Error ? error.name : typeof error}, which the errors log tells of`
}

const isBoard = (value: unknown): value is Snapshot => typeof value === 'object' && value !== null && Array.isArray((value as Snapshot).items)
const isFunding = (value: unknown): value is FundingDirs => typeof value === 'object' && value !== null && Array.isArray((value as FundingDirs).claude) && Array.isArray((value as FundingDirs).codex)

const NO_FUNDING: FundingDirs = { at: '', claude: [], codex: [] }

/**
 * The sessions the judgement is to know: those of the record, and those whose window is being opened. Where both hold a name, the one that was started later is
 * taken, so that a session started anew is not judged by what the one before it was.
 */
const sessionsOf = (record: readonly TicketSession[], starting: readonly Starting[]): readonly Starting[] => {
  const isNewer = (one: Starting, than: Starting): boolean => than.name === one.name && Date.parse(one.startedAt) >= Date.parse(than.startedAt)
  const newer = starting.filter((one) => !record.some((session) => session.name === one.name && !isNewer(one, session)))
  return [...record.filter((session) => !newer.some((one) => one.name === session.name)), ...newer]
}

const isNamedIn = (config: Config, sessions: readonly Starting[]) => (name: string): boolean =>
  // A liaison whose notifications are off has no role, and is still started and moved with the team's members.
  roleOf(name, config) !== null || namedMembers(config).some((one) => one.name === name) || config.guardedNames?.includes(name) === true || (config.launch?.ticket !== undefined && sessions.some((one) => one.name === name))

const hasFolderMode = (dir: string): boolean => (statSync(dir).mode & 0o7777) === FOLDER_MODE

/**
 * The first writing for a team makes the folder of its copy, so that a new team needs nothing of root. Its mode is seen to each time, so that a writing that stopped
 * between the two steps is made good by the next. Linux drops the set-group-id bit without a word when the owner is not in the group, and then the files written
 * here would not be the group's to read.
 */
function ensureFolder(dir: string): void {
  try {
    mkdirSync(dir, { mode: FOLDER_MODE })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  if (hasFolderMode(dir)) return
  chmodSync(dir, FOLDER_MODE)
  if (!hasFolderMode(dir)) throw new Error(`${dir} cannot be given its group: the account that writes it is to be a member of the group of the folder above`)
}

/**
 * The lines the copy adds to the patterns, from the eleventh: the names of the folder of the states, of the folder of the copies and of the folder the sessions write
 * in, as one extended regular expression (a call that names one is asked of node, which keeps them from the team's agents), then the drop folder of the team, where its
 * sessions write.
 */
function copyLines(p: Paths, viewDir: string): readonly [names: string, dropDir: string] {
  const marked = readMarker(p.viewMarker)
  const dropRoot = marked !== null && 'roots' in marked ? marked.roots.dropRoot : undefined
  const folders = [dirname(p.dir), dirname(viewDir), ...(dropRoot === undefined ? [] : [dropRoot])]
  const names = folders.map((folder) => basename(folder).replace(/[.[\]{}()*+?^$|\\]/g, '\\$&')).join('|')
  return [names, dropRoot === undefined ? '' : join(dropRoot, basename(viewDir))]
}

/** The copy is whole without this file, which only keeps node from being started: one that cannot be written is logged, and every call asks node. */
function putShellPatterns({ p, ports }: Publishing, config: Config, viewDir: string, isStillOurs: () => boolean): void {
  try {
    writeShellCopy(viewDir, `${shellPatternsText(config, ports)}${[SHELL_FORM, ...copyLines(p, viewDir)].join('\n')}\n`, isStillOurs)
  } catch (error) {
    logged(p, error)
  }
}

/** The copy is written whether or not the old ones could be removed. */
function prune(p: Paths, viewDir: string): void {
  try {
    pruneViewFiles(viewDir)
  } catch (error) {
    logged(p, error)
  }
}

function writeCopy(publishing: Publishing, viewDir: string, isStillOurs: () => boolean): Published {
  const { p, ports, now } = publishing
  const config = loadConfig(p.dir)
  if (config === null) return failed('the configuration of the team cannot be read')
  if (config.adapters !== undefined && 'module' in config.adapters) {
    return failed('`adapters.module` is set: what a module reads of the configuration cannot be told, so no copy is made for such a team')
  }
  const board = readRecord(p.snapshot, isBoard) ?? null
  const ticketSessions = sessionsOf(readRecords<TicketSession>(p.ticketSessions), readStarting(p))
  const fundingDirs = config.launch?.funding === undefined ? NO_FUNDING : (readRecord(p.fundingDirs, isFunding) ?? NO_FUNDING)
  ensureFolder(viewDir)
  removeShellCopies(viewDir)
  const boardCopy = writeBoardCopy(viewDir, board, isStillOurs)
  if (boardCopy === 'too long') return failed('the board is longer than its copy may be')
  if (boardCopy === 'overtaken') return takenOver()
  const settings = { config, isKeptOut: keepsAgentsOut(config, ports), ticketSessions: ticketSessions as readonly TicketSession[], fundingDirs }
  const settingsCopy = writeSettingsCopy(viewDir, settings, now, isStillOurs)
  if (settingsCopy === 'too long') return failed('the settings are longer than their copy may be')
  if (settingsCopy === 'overtaken') return takenOver()
  if (publishing.isBeforeUse !== true) {
    putShellPatterns(publishing, config, viewDir, isStillOurs)
    prune(p, viewDir)
  }
  return { kind: 'published', isNamed: isNamedIn(config, ticketSessions) }
}

function writeUnderLock(publishing: Publishing, viewDir: string): Published {
  try {
    const held = withViewLock(publishing.p.dir, (isStillOurs) => writeCopy(publishing, viewDir, isStillOurs))
    return held === null ? failed('another writing of the copy holds its lock', null) : held.value
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error), noteOf(error))
  }
}

export function publishView(publishing: Publishing): Published {
  const { p, now } = publishing
  const located = locateView(p.viewMarker, p.dir)
  if (located === null) return { kind: 'off' }
  if (isGone(p.dir)) return { kind: 'gone' }
  const done = 'problem' in located ? failed(located.problem) : writeUnderLock(publishing, located.viewDir)
  if (!(done.kind === 'failed' && done.note === null)) noteWriting(p, now, done.kind === 'failed' ? done.note : null)
  return done
}

/** For the end of a command or of a runtime call, whose answer stays what it is: a writing that failed is logged. */
export function publishAndLog(publishing: Publishing): void {
  const done = publishView(publishing)
  if (done.kind === 'failed') logged(publishing.p, new Error(done.reason))
}

/**
 * After a command, also one that failed. Nothing is looked at for a team that has no copy, and nothing thrown here takes the place of what the command said.
 * `portsOf` builds what the harness reaches the outside by, which is asked only when there is a copy to write.
 */
export function publishAfter(p: Paths, portsOf: (config: Config) => Publishing['ports'], now: Date): void {
  if (p.isDropUser) return
  try {
    if (locateView(p.viewMarker, p.dir) === null || isGone(p.dir)) return
    const config = loadConfig(p.dir)
    if (config === null) throw new Error('the configuration of the team cannot be read')
    publishAndLog({ p, ports: portsOf(config), now })
  } catch (error) {
    noteWriting(p, now, noteOf(error))
    logged(p, error)
  }
}
