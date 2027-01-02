/** Whether an account other than root, or than the ones named, could change what a path of this machine leads to. */
import { lstatSync, readdirSync, readlinkSync, type Stats } from 'node:fs'
import { dirname, join } from 'node:path'

/** What the file system says of one name, without following a link. */
export type Entry = { readonly uid: number; readonly mode: number; readonly kind: 'file' | 'folder' | 'link' | 'other' }

export type FileFacts = {
  readonly entry: (path: string) => Entry | null
  readonly linkTarget: (path: string) => string
  readonly names: (folder: string) => readonly string[]
}

const kindOf = (stats: Stats): Entry['kind'] => {
  if (stats.isSymbolicLink()) return 'link'
  if (stats.isDirectory()) return 'folder'
  return stats.isFile() ? 'file' : 'other'
}

/** The facts as this machine's file system tells them. */
export const fileFacts: FileFacts = {
  entry: (path) => {
    const stats = lstatSync(path, { throwIfNoEntry: false })
    return stats === undefined ? null : { uid: stats.uid, mode: stats.mode, kind: kindOf(stats) }
  },
  linkTarget: (path) => readlinkSync(path),
  names: (folder) => readdirSync(folder),
}

const GROUP_OR_OTHERS_WRITE = 0o022
const STICKY = 0o1000
const MOST_LINKS = 40

const partsOf = (path: string): readonly string[] => path.split('/').filter((part) => part !== '' && part !== '.')

/**
 * In a sticky folder, an account that may write there can add names, but cannot remove or rename a name of root's. So such a folder may stand on the way to a
 * file (a package store is one), and not be what is trusted itself.
 */
function canBeChanged(entry: Entry, isOnTheWay: boolean): boolean {
  if ((entry.mode & GROUP_OR_OTHERS_WRITE) === 0) return false
  return !(isOnTheWay && entry.kind === 'folder' && (entry.mode & STICKY) !== 0)
}

/**
 * Why an account other than root could change what a path leads to, or null. Every name on the way is looked at, through links, by its owner and mode. A caller
 * that looks at an account's own folder names that account's user id beside root's.
 */
export function pathProblem(path: string, facts: FileFacts, owners: readonly number[] = [0]): string | null {
  let current = '/'
  let pending = partsOf(path)
  let links = 0
  const root = facts.entry('/')
  if (root === null || root.uid !== 0 || canBeChanged(root, true)) return '/ can be changed by an account other than root'
  while (pending.length > 0) {
    const [name = '', ...rest] = pending
    pending = rest
    if (name === '..') {
      current = dirname(current)
      continue
    }
    const next = join(current, name)
    const entry = facts.entry(next)
    if (entry === null) return `${next} does not exist`
    if (!owners.includes(entry.uid)) return `${next} does not belong to root${owners.length > 1 ? ' or to the account the folder is for' : ''}`
    if (entry.kind === 'link') {
      links += 1
      if (links > MOST_LINKS) return `${path} goes through too many links`
      const target = facts.linkTarget(next)
      if (target.startsWith('/')) current = '/'
      pending = [...partsOf(target), ...pending]
      continue
    }
    if (canBeChanged(entry, true)) return `${next} can be written by an account other than root`
    current = next
  }
  // What the path leads to may be a folder that was passed on the way: a link that ends in `..` stops at one.
  const reached = facts.entry(current)
  if (reached === null || canBeChanged(reached, false)) return `${current} can be written by an account other than root`
  return null
}

/** The same for a folder and everything in it: each name is root's, and a link leads only to what is root's. */
export function treeProblem(folder: string, facts: FileFacts): string | null {
  const own = pathProblem(folder, facts)
  if (own !== null) return own
  for (const name of facts.names(folder)) {
    const path = join(folder, name)
    const kind = facts.entry(path)?.kind
    const problem = kind === 'folder' ? treeProblem(path, facts) : pathProblem(path, facts)
    if (problem !== null) return problem
  }
  return null
}
