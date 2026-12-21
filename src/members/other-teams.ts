import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { siblingStateDirs } from '../tickets/epic-sharing.ts'

/** The names of a team's lead and members as its configuration lists them; empty when it cannot be read. Nothing is written. */
function namesOf(dir: string): readonly string[] {
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as { techlead?: unknown; members?: unknown }
    const members = Array.isArray(raw.members) ? raw.members : []
    return [raw.techlead, ...members].filter((name): name is string => typeof name === 'string' && name !== '')
  } catch {
    return []
  }
}

/**
 * The team each lead and member of the other teams on this machine belongs to (name to the team's folder name): the folders next to this team's state directory that
 * have a configuration, as `siblingStateDirs` finds them. A team that keeps its state elsewhere is not found, and a name that two teams list belongs to the first in the
 * order of their folders. The folders are read and nothing is written.
 */
export function memberHomes(stateDir: string): ReadonlyMap<string, string> {
  const homes = new Map<string, string>()
  for (const dir of siblingStateDirs(stateDir)) for (const name of namesOf(dir)) if (!homes.has(name)) homes.set(name, basename(dir))
  return homes
}

/** What to add to a name that is not in this team's configuration, when another team's configuration lists it: whose it is, and who gives it work. */
export const homeNote = (homes: ReadonlyMap<string, string>, name: string): string => {
  const team = homes.get(name)
  return team === undefined ? '' : ` (a member of the team ${team}: its lead hands it work, not this team)`
}
