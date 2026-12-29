import { lstatSync } from 'node:fs'
import { isInsideOnDisk } from './disk-names.ts'
import { ledByOptions } from './folder-paths.ts'
import { checkTime } from './judging-time.ts'
import { canonical } from './real-paths.ts'

/** What may stand for a `..`, or for more than one word: a pattern, braces, a group, and a sign of an address written as a number. */
const MAY_BE_MORE = /[*?[\](){}^#]|%2e/i

const isMore = (text: string): boolean => MAY_BE_MORE.test(text)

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

/** How many times words may go up: what `..` they are written with. */
const climbsIn = (words: readonly string[]): number => words.reduce((all, word) => all + word.split('..').length - 1, 0)

/** Where one name of a path ends, in a word that is a path, an address or a line of code. */
const BETWEEN_NAMES = /[/\\%\s;&|<>()'"=,:]+/

/** How many times words may go up, also where a word stands for more than it says: braces or a pattern can make a `..` of any name in it, and of no more than one. */
const mostClimbs = (words: readonly string[]): number =>
  climbsIn(words) + words.reduce((all, word) => all + (MAY_BE_MORE.test(word) ? word.split(BETWEEN_NAMES).filter((name) => name !== '').length : 0), 0)

/** Whether a guarded place is in the first folder that is missing on the way to a folder, so that the names below it matter. */
const holdsGuarded = ({ there, missing }: { readonly there: string; readonly missing: readonly string[] }, guarded: readonly string[]): boolean => {
  const first = `${there}/${missing[0]}`
  return [first, canonical(first)].some((one) => guarded.some((place) => isInsideOnDisk(place, one)))
}

/**
 * Cuts a folder that options one after another lead to (`git -C a -C b -C c`) where more names would not tell it apart, so that the folders do not grow with the number of the
 * options. It cuts only what `foldersToldApart` judges as one: as many names below the folder that is there as the words and the options can climb, and one more. After every `..` of
 * them such a folder is still not on the disk, below the same one. `given` are the folders of the options, with their variables written out.
 */
export function cutWhereAlike(given: readonly string[], words: readonly string[], guarded: readonly string[]): (folder: string) => string {
  const isAnyMore = given.some(isMore)
  const depth = mostClimbs(words) + mostClimbs(given) + 1
  const known = new Map<string, boolean>()
  return (folder) => {
    const end = endOnDisk(folder, known)
    if (end === null || end.missing.length <= depth || holdsGuarded(end, guarded)) return folder
    // A name that stands for more than it says is kept, as `foldersToldApart` keeps it, also one that is there.
    if (end.missing.some(isMore) || (isAnyMore && isMore(end.there))) return folder
    return `${end.there}/${end.missing.slice(0, depth).join('/')}`
  }
}

/**
 * The folders that the options of a command give, without those that are judged like one that is kept. A build line gives an option for each of its settings (`-DNAME=value`), and each may
 * be a folder; most are not on the disk. In a folder that is not there, and that no guarded place is in, a word leads to nothing the guard keeps unless its `..` lead out again,
 * and then to the same place from every such folder below the same one that is there, as many names down. So one is judged for each such place and depth, and all deeper than the words can climb are one.
 */
export function foldersToldApart(folders: Iterable<string>, words: readonly string[], guarded: readonly string[], most = Number.POSITIVE_INFINITY): readonly string[] {
  const climbs = mostClimbs(words)
  const known = new Map<string, boolean>()
  const seen = new Set<string>()
  const kinds = new Set<string>()
  const apart: string[] = []
  for (const folder of folders) {
    checkTime()
    if (seen.has(folder)) continue
    seen.add(folder)
    const end = endOnDisk(folder, known)
    // A name that stands for more than it says may be another folder on the disk.
    if (end !== null && end.missing.length > 0 && !holdsGuarded(end, guarded) && !end.missing.some(isMore)) {
      const kind = JSON.stringify([end.there, Math.min(end.missing.length, climbs + 1)])
      if (kinds.has(kind)) continue
      kinds.add(kind)
    }
    apart.push(folder)
    if (apart.length > most) break
  }
  return apart
}

/**
 * The folders that options lead to from each folder a command may start in (`given`), and those of them that are judged (`apart`). They are made one at a time, and once more than `most` are
 * told apart no further one is made: that is already more than can be judged, and `given` is then cut short too.
 */
export function foldersFromStarts(starts: readonly { readonly from: string | null; readonly given: readonly string[] }[], words: readonly string[], guarded: readonly string[], most: number): { readonly given: readonly string[]; readonly apart: readonly string[] } {
  const made: string[] = []
  function* each(): Generator<string, void> {
    for (const { from, given } of starts) {
      for (const folder of ledByOptions(from, given, cutWhereAlike(given, words, guarded))) {
        made.push(folder)
        yield folder
      }
    }
  }
  return { apart: foldersToldApart(each(), words, guarded, most), given: made }
}
