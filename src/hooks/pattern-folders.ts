import { readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { checkTime } from './judging-time.ts'
import { hasPattern, patternMatches } from './pattern-reach.ts'

/** The most entries of one folder, and the most links in it, that are looked at to tell what a pattern stands for; and the most folders a pattern may stand for. */
export const MOST_ENTRIES_READ = 32768
export const MOST_LINKS_READ = 1024
export const MOST_FOLDERS_MATCHED = 64

/** What a pattern that stands in a folder name is on the disk: the folders it matches, or `null` where that cannot be told (more entries, links or matches than are looked at, braces, a group, `**`). */
export type Matched = readonly string[] | null

const isSimple = (part: string): boolean => !/[{}()]/.test(part) && !/\*{2,}/.test(part)

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The folders in one folder whose names a pattern matches (a link counts where it leads to a folder); `null` where the folder holds more than is looked at. */
function namesMatching(folder: string, pattern: string): readonly string[] | null {
  checkTime()
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return []
  }
  if (entries.length > MOST_ENTRIES_READ) return null
  const matching = entries.filter((entry) => patternMatches(pattern, entry.name))
  if (matching.filter((entry) => entry.isSymbolicLink()).length > MOST_LINKS_READ) return null
  return matching.filter((entry) => {
    if (!entry.isSymbolicLink()) return entry.isDirectory()
    checkTime()
    return isFolder(join(folder, entry.name))
  }).map((entry) => join(folder, entry.name))
}

/**
 * The folders that a path with patterns names, from a folder (or from `/` where the path starts there), by looking at the disk one pattern at a time. The folders written out in the path stay
 * as written, and a `..` goes up as the text says. `null` where the pattern is not one that is read here, or stands for more than is looked at.
 */
export function foldersMatching(from: string, path: string): Matched {
  const parts = path.split('/')
  let folders: readonly string[] = [path.startsWith('/') ? '/' : from]
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (!hasPattern(part) && !/[{}()]/.test(part)) {
      folders = folders.map((folder) => resolve(folder, part))
      continue
    }
    if (!isSimple(part)) return null
    const next: string[] = []
    for (const folder of folders) {
      const found = namesMatching(folder, part)
      if (found === null) return null
      next.push(...found)
      if (next.length > MOST_FOLDERS_MATCHED) return null
    }
    folders = next
  }
  return [...new Set(folders.filter((folder) => isFolder(folder)))]
}
