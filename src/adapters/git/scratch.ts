import { readdirSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/**
 * Removes `path` and the siblings named `<basename>-<letter>...` (the folders a session left beside its main one: `agency-42-mutants`), and no other: `app-4` takes
 * `app-4-mutants` but not `app-4-12`, which is the folder of another session. Returns what was removed; a folder that cannot be removed stays.
 */
export function removeScratch(path: string, remove: (folder: string) => void = (folder) => rmSync(folder, { recursive: true, force: true })): readonly string[] {
  const parent = dirname(path)
  const name = basename(path)
  let names: readonly string[]
  try {
    names = readdirSync(parent)
  } catch {
    return []
  }
  const removed: string[] = []
  for (const found of names.filter((one) => one === name || new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[A-Za-z]`).test(one))) {
    try {
      remove(join(parent, found))
      removed.push(join(parent, found))
    } catch {
      // Left for the next call.
    }
  }
  return removed
}
