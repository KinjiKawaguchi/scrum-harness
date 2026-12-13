import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { paths, type Paths } from '../store.ts'
import { readRequests } from './store.ts'
import type { OwnerRequest } from './types.ts'

/** The folder that holds the state directories of an org's teams: each team is `<teams>/<team>` with its configuration in it. */
const TEAMS_FOLDER = 'teams'

/** The state directories of the other teams of this team's org: the folders beside its own, under `teams`, that hold a configuration. None when this team's directory is not in such a folder. */
export function otherTeamDirs(p: Paths): readonly string[] {
  const folder = dirname(p.dir)
  if (basename(folder) !== TEAMS_FOLDER) return []
  try {
    return readdirSync(folder)
      .map((name) => join(folder, name))
      .filter((dir) => dir !== p.dir && existsSync(join(dir, 'config.json')))
      .toSorted()
  } catch {
    return []
  }
}

/** The requests of this team and of every other team of its org. A request that names an item reaches the owner's inbox whichever team filed it. */
export function readOrgRequests(p: Paths): readonly OwnerRequest[] {
  return [...readRequests(p), ...otherTeamDirs(p).flatMap((dir) => readRequests(paths(dir)))]
}
