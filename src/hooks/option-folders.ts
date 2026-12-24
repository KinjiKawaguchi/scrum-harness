import { lstatSync } from 'node:fs'
import { isInsideOnDisk } from './disk-names.ts'
import { checkTime } from './judging-time.ts'
import { canonical } from './real-paths.ts'

/** What may stand for a `..`, or for more than one word: a pattern, braces, a group, and a sign of an address written as a number. */
const MAY_BE_MORE = /[*?[\](){}^#]|%2e/i

/** Where a folder stops being on the disk: the last part of its path that is there, and the names below it that are not. Null where that cannot be told. */
function endOnDisk(folder: string, known: Map<string, boolean>): { readonly there: string; readonly missing: readonly string[] } | null {
  const names = folder.split('/').filter((name) => name !== '')
  let there = ''
  for (const [at, name] of names.entries()) {
    const next = `${there}/${name}`
    try {
      if (!known.has(next)) known.set(next, lstatSync(next, { throwIfNoEntry: false }) !== undefined)
    } catch {
      return null
    }
    if (known.get(next) === false) return { there, missing: names.slice(at) }
    there = next
  }
  return { there, missing: [] }
}

/**
 * The folders that the options of a command give, without those that are judged like one that is kept. A build line gives an option for each of its settings (`-DNAME=value`), and each may
 * be a folder; most are not on the disk. In a folder that is not there, and that no guarded place is in, a word leads to nothing the guard keeps unless its `..` lead out again,
 * and then to the same place from every such folder below the same one that is there, as many names down. So one is judged for each such place and depth, and all deeper than the words can climb are one.
 */
export function foldersToldApart(folders: readonly string[], words: readonly string[], guarded: readonly string[]): readonly string[] {
  if (folders.length < 2 || words.some((word) => MAY_BE_MORE.test(word))) return folders
  const climbs = words.reduce((all, word) => all + word.split('..').length - 1, 0)
  const known = new Map<string, boolean>()
  const kept = new Set<string>()
  return folders.filter((folder) => {
    checkTime()
    const end = endOnDisk(folder, known)
    if (end === null || end.missing.length === 0) return true
    const first = `${end.there}/${end.missing[0]}`
    if ([first, canonical(first)].some((one) => guarded.some((place) => isInsideOnDisk(place, one)))) return true
    const kind = JSON.stringify([end.there, Math.min(end.missing.length, climbs + 1)])
    if (kept.has(kind)) return false
    kept.add(kind)
    return true
  })
}
