import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { checkTime } from './judging-time.ts'
import { MOST_ENTRIES_READ, MOST_FOLDERS_MATCHED } from './pattern-folders.ts'
import { hasPattern, patternMatches } from './pattern-reach.ts'

/** How many patterns in one path are followed through the disk, one after the other. */
const MOST_PATTERNS_FOLLOWED = 6

/**
 * The paths that a path with patterns makes where a pattern in it stands for a link: the link is put in place of the pattern, and its target in place of the link, so that what follows it is read
 * from where the disk takes it. The folders matched are looked at only where `isRelevant` says that what follows the pattern may lead somewhere that is guarded, and only so far as the limits of
 * a look at the disk (entries, folders). `null` where more than that would have to be looked at, or where a pattern is not one that is read here.
 */
export function throughLinks(path: string, canonical: (path: string) => string, isRelevant: (rest: readonly string[]) => boolean): readonly string[] | null {
  const found: string[] = []
  const queue: { readonly path: string; readonly depth: number }[] = [{ path, depth: 0 }]
  while (queue.length > 0) {
    const { path: current, depth } = queue.shift() as { path: string; depth: number }
    const parts = current.split('/')
    const at = parts.findIndex((part) => hasPattern(part) || /[{}()]/.test(part))
    if (at === -1) continue
    const rest = parts.slice(at + 1)
    if (!isRelevant(rest)) continue
    // Braces, a group and `**` are not read here: where names follow them that may lead to a guarded folder, the path counts as reaching; a last name is the text's to judge.
    if (/[{}()]|\*{2,}/.test(parts[at] as string)) {
      if (rest.some((part) => part !== '' && part !== '.')) return null
      continue
    }
    if (depth >= MOST_PATTERNS_FOLLOWED) return null
    const folder = canonical(parts.slice(0, at).join('/') || '/')
    checkTime()
    let entries
    try {
      entries = readdirSync(folder, { withFileTypes: true })
    } catch {
      continue
    }
    if (entries.length > MOST_ENTRIES_READ) return null
    const matching = entries.filter((entry) => patternMatches(parts[at] as string, entry.name))
    for (const entry of matching) {
      const next = join(entry.isSymbolicLink() ? canonical(join(folder, entry.name)) : join(folder, entry.name), ...rest)
      if (entry.isSymbolicLink()) found.push(next)
      queue.push({ path: next, depth: depth + 1 })
      if (found.length + queue.length > MOST_FOLDERS_MATCHED) return null
    }
  }
  return found
}
