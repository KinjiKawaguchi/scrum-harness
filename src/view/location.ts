/**
 * Whether the calls of a team are judged from a copy, and where that copy goes. The one file of `ViewMarker` names two folders: the state folder of such a team is
 * `<stateRoot>/<id>` and its copy is `<viewRoot>/<id>`, so that a new team changes nothing in the file. A team whose state folder is elsewhere, and any team of a
 * machine without the file, has no copy. A file that is there and cannot be trusted or read is a problem, never the same as none.
 */
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileFacts, pathProblem } from '../trust/ownership.ts'
import { TEAM_ID } from '../trust/team-id.ts'
import type { ViewMarker } from './marker.ts'

export type Located = null | { readonly viewDir: string } | { readonly problem: string }

/** `serviceUid` and `dropRoot` are read by the side that judges: the account that writes the copies, and the folder below which the sessions of a team write. */
export type Roots = { readonly stateRoot: string; readonly viewRoot: string; readonly serviceUid?: number; readonly dropRoot?: string }

/** Null where there is no marker. */
export type Marked = null | { readonly roots: Roots } | { readonly problem: string }

const isAbsolutePath = (value: unknown): value is string => typeof value === 'string' && value.startsWith('/')

const isAccountId = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0

function isThere(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined
  } catch {
    // A folder on the way that cannot be looked into: the file may be there.
    return true
  }
}

function parsed(text: string): Roots | null {
  try {
    const value = JSON.parse(text) as Partial<Roots> | null
    if (!isAbsolutePath(value?.stateRoot) || !isAbsolutePath(value?.viewRoot)) return null
    const { stateRoot, viewRoot, serviceUid, dropRoot } = value
    return { stateRoot, viewRoot, ...(isAccountId(serviceUid) ? { serviceUid } : {}), ...(isAbsolutePath(dropRoot) ? { dropRoot } : {}) }
  } catch {
    return null
  }
}

/** Where a path leads, through links, as far as this account can follow it; what it cannot see is joined as it is written. */
function realOf(path: string): string {
  const written = resolve(path)
  try {
    return realpathSync(written)
  } catch {
    const parent = dirname(written)
    return parent === written ? written : join(realOf(parent), basename(written))
  }
}

/** A folder by what it is on the disk: one folder has one, however its path is written. */
type Folder = { readonly dev: bigint; readonly ino: bigint }

/** The folder a path leads to: null where there is none, `unseen` where there may be one that this account cannot follow. */
function folderAt(path: string): Folder | null | 'unseen' {
  try {
    const { dev, ino } = statSync(path, { bigint: true })
    return { dev, ino }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : 'unseen'
  }
}

/**
 * The names that lead down from `root` to `path`, or null where `path` is not below it. Folders are compared as they are on the disk, never as they are written:
 * another case, another form of an accent or another way to the same volume is the same folder. Where something on the way cannot be followed and `root` is not
 * passed, it cannot be told, which is never taken for being outside.
 */
function namesBelow(root: Folder, path: string): readonly string[] | null | 'unseen' {
  let current = path
  let below: readonly string[] = []
  let isUnseen = false
  for (;;) {
    const at = folderAt(current)
    if (at === 'unseen') isUnseen = true
    else if (at !== null && at.dev === root.dev && at.ino === root.ino) return below
    const parent = dirname(current)
    if (parent === current) return isUnseen ? 'unseen' : null
    below = [basename(current), ...below]
    current = parent
  }
}

function viewFor({ stateRoot, viewRoot }: Roots, stateDir: string): Located {
  const root = folderAt(resolve(stateRoot))
  if (root === null || root === 'unseen') return { problem: `the folder of the states ${stateRoot} cannot be looked at` }
  const below = namesBelow(root, realOf(stateDir))
  if (below === null) return null
  if (below === 'unseen') return { problem: `where ${stateDir} leads cannot be told by this account` }
  const [id = '', ...more] = below
  return more.length === 0 && TEAM_ID.test(id) ? { viewDir: join(viewRoot, id) } : { problem: `${stateDir} is not the folder of a team directly under ${stateRoot}` }
}

export function readMarker({ path, owners }: ViewMarker): Marked {
  if (!isThere(path)) return null
  try {
    const untrusted = pathProblem(path, fileFacts, [0, ...owners])
    if (untrusted !== null) return { problem: untrusted }
    const roots = parsed(readFileSync(path, 'utf8'))
    return roots === null ? { problem: `${path} does not name the folder of the states and the folder of the copies` } : { roots }
  } catch {
    return { problem: `${path} cannot be read` }
  }
}

/** A team that is gone has no state folder. One that cannot be looked at is not the same as gone. */
export function isGone(stateDir: string): boolean {
  try {
    return statSync(stateDir, { throwIfNoEntry: false }) === undefined
  } catch {
    return false
  }
}

export function locateView(marker: ViewMarker, stateDir: string): Located {
  const marked = readMarker(marker)
  return marked === null || 'problem' in marked ? marked : viewFor(marked.roots, stateDir)
}

/** Where the judgement of a team reads and writes: its copy, the account whose files of it are believed, and the drop folder of its sessions. */
export type Reading = null | { readonly viewDir: string; readonly dropDir: string; readonly owner: number } | { readonly problem: string }

export function locateReading(marker: ViewMarker, stateDir: string): Reading {
  const marked = readMarker(marker)
  if (marked === null || 'problem' in marked) return marked
  const located = viewFor(marked.roots, stateDir)
  if (located === null || 'problem' in located) return located
  const { serviceUid, dropRoot } = marked.roots
  if (serviceUid === undefined || dropRoot === undefined) return { problem: `${marker.path} does not name the account that writes the copies and the folder the sessions write in` }
  return { viewDir: located.viewDir, dropDir: join(dropRoot, basename(located.viewDir)), owner: serviceUid }
}
