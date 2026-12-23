import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { checkTime } from './judging-time.ts'

/**
 * A path for a file that a word names, as the disk reads it. The disk goes up from the folder that a link leads to when `..` stands behind a link to a folder, and `resolve` takes `..`
 * out as text, which names the folder that holds the link: another file than the one that is opened. The folders in front of each `..` are looked at on the disk first, where they are
 * there; what is not there is read as text.
 */

/** The real path of a folder that is there, or the path as it is. */
function physical(path: string): string {
  checkTime()
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/** The path from the folder, with `..` applied the way the disk applies it, and `.` and empty parts left out. */
export function resolved(folder: string, path: string): string {
  const full = path.startsWith('/') ? path : `${folder}/${path}`
  if (!full.split('/').includes('..')) return resolve(full)
  let current = ''
  for (const segment of full.split('/')) {
    if (segment === '' || segment === '.') continue
    current = segment === '..' ? (current === '' ? '' : dirname(physical(current))) : `${current}/${segment}`
    if (current === '/') current = ''
  }
  return current === '' ? '/' : current
}

/**
 * Every path a word may name from the folder: as the disk reads it, and with `..` taken out as text. The shell hands the word to the disk as it is, while the file tools, and programs that make
 * a path absolute first, take `..` out as text before they open it. The guard does not know which of the two reads a word, so a file is guarded when either of them names it.
 */
export function readingsOf(folder: string, path: string): readonly string[] {
  return [...new Set([resolved(folder, path), resolve(folder, path)])]
}

/** Whether a word has a pattern or braces in a part in front of a `..`: the folders it stands for may be links, and the disk goes up from where one of them leads, which is not known. */
export function hasPatternBeforeDots(word: string): boolean {
  const parts = word.split('/')
  const last = parts.lastIndexOf('..')
  return last > 0 && parts.slice(0, last).some((part) => /[*?[{]/.test(part))
}
