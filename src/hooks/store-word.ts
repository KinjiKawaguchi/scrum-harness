/**
 * Whether a word of a line is a file of the harness's store, for the list of what may be given one: the configuration, the file of patterns, or a place in the
 * message store or beside it, written out or read from a folder that the line shows. A folder that only holds the store is not one. A pattern is read as a name,
 * so that it is one only where what is written out in front of it is in the store already.
 */
import { isInsideOnDisk, isSameOnDisk } from './disk-names.ts'
import { readingsOf } from './folder-paths.ts'
import { canonical, targetsOf } from './real-paths.ts'
import { bracesExpanded } from './spelled-names.ts'
import { pathsWritten } from './written-part.ts'

export type Store = {
  readonly files: readonly string[]
  readonly folders: readonly string[]
  /** Whether a path names a file of the store by the names it has in any folder, for where the folder is not known. */
  readonly isNamed: (path: string) => boolean
  /** The same for the parts that are written out of a word that a variable or a substitution is in. */
  readonly isNamedInParts: (word: string) => boolean
}

function isPlace(path: string, store: Store): boolean {
  const isFile = (target: string): boolean => store.files.some((file) => isSameOnDisk(target, file) || isSameOnDisk(target, canonical(file)))
  const isInFolder = (target: string): boolean => store.folders.some((folder) => isInsideOnDisk(target, folder) || isInsideOnDisk(target, canonical(folder)))
  return targetsOf(path).some((target) => isFile(target) || isInFolder(target))
}

function isPath(word: string, cwd: string | null, store: Store): boolean {
  // What stands in front of a group is a path of its own too.
  const group = word.indexOf('()')
  if (group >= 0 && isPath(word.slice(0, group), cwd, store)) return true
  return bracesExpanded(word).some((path) => {
    if (path.startsWith('/')) return isPlace(path, store)
    if (cwd === null) return store.isNamed(path)
    return readingsOf(cwd, path).some((reading) => isPlace(reading, store))
  })
}

/** `cwd` is null where the folder is not known. */
export function isStoreWord(word: string, cwd: string | null, store: Store): boolean {
  if (!word.includes('$')) return isPath(word, cwd, store)
  return store.isNamedInParts(word) || pathsWritten(word).some((path) => isPath(path, cwd, store))
}
