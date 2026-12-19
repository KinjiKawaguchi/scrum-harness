import { lstatSync, readdirSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { Run } from '../run.ts'

/** What git holds of a file: its mode (`120000` for a link) and the object that is its content. */
type Held = { readonly mode: string; readonly sha: string }

/** The files and links under each of `names` in `dir`, as paths from `dir`; a folder is only walked, never followed through a link. */
function entriesUnder(dir: string, names: readonly string[]): readonly string[] {
  const walk = (relative: string): readonly string[] => {
    const stat = lstatSync(join(dir, relative), { throwIfNoEntry: false })
    if (stat === undefined) return []
    if (!stat.isDirectory()) return [relative]
    return readdirSync(join(dir, relative)).flatMap((child) => walk(join(relative, child)))
  }
  return names.flatMap(walk)
}

/** The files of `ref` under `names`, by path. Null when git cannot list them. */
function heldAt(run: Run, dir: string, ref: string, names: readonly string[]): ReadonlyMap<string, Held> | null {
  const listed = run('git', ['-C', dir, 'ls-tree', '-r', '-z', ref, '--', ...names])
  if (listed.status !== 0) return null
  const lines = listed.stdout.split('\0').filter((line) => line !== '')
  return new Map(lines.map((line): readonly [string, Held] => {
    const [meta = '', path = ''] = line.split('\t')
    const [mode = '', , sha = ''] = meta.split(' ')
    return [path, { mode, sha }]
  }))
}

/** The object git would make of a file as it is on disk (no filters), or of the text a link holds. Null when it cannot say. */
function hashOf(run: Run, dir: string, relative: string): { readonly sha: string; readonly isLink: boolean } | null {
  const isLink = lstatSync(join(dir, relative)).isSymbolicLink()
  const hashed = isLink ? run('git', ['-C', dir, 'hash-object', '--stdin'], undefined, readlinkSync(join(dir, relative))) : run('git', ['-C', dir, 'hash-object', '--no-filters', '--', relative])
  return hashed.status === 0 ? { sha: hashed.stdout.trim(), isLink } : null
}

/**
 * The files and links of the worktree `dir` under `names` that the common ancestor of the worktree's HEAD and `baseCommit` does not have as they are, whichever way
 * they came to be there: written, moved in, unpacked, restored by git, committed on the branch. A file the ancestor has, with the content it has, is not one. Null
 * when the ancestor, its files or a file of the worktree cannot be read. `baseCommit` is a commit GitHub named, not a ref of the clone, which a session can move; the
 * commits behind it are fixed by their hashes, so the ancestor is what GitHub has whatever the session wrote.
 */
export function changedFrom(run: Run, dir: string, baseCommit: string, names: readonly string[]): readonly string[] | null {
  try {
    const ancestor = run('git', ['-C', dir, 'merge-base', 'HEAD', baseCommit])
    if (ancestor.status !== 0 || !/^[0-9a-f]{40}$/.test(ancestor.stdout.trim())) return null
    const held = heldAt(run, dir, ancestor.stdout.trim(), names)
    if (held === null) return null
    return entriesUnder(dir, names).filter((relative) => {
      const was = held.get(relative)
      const is = hashOf(run, dir, relative)
      return was === undefined || is === null || was.sha !== is.sha || (was.mode === '120000') !== is.isLink
    }).toSorted()
  } catch {
    return null
  }
}
