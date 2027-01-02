/**
 * What `check` says of the copies: whether the marker of root and the fixed configuration name the same folders, whether the session account can reach the folder
 * of the states as far as its name and the folder of the copies, and which copies are of no team. Nothing here changes or removes anything.
 */
import { readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { readMarker, type Roots } from '../view/location.ts'
import type { ViewMarker } from '../view/marker.ts'
import type { FixedConfig } from './fixed-config.ts'

export type Account = { readonly uid: number; readonly gids: readonly number[]; readonly groups: readonly string[] }

export type ViewFacts = {
  readonly marker: ViewMarker
  /** The names under the folder of the states */
  readonly teams: readonly string[]
  readonly session: Account | null
}

export type ViewReport = { readonly isSound: boolean; readonly lines: readonly string[] }

/** By device and number, so that a link, or letters of another case where the file system does not tell them apart, name the same folder. */
function isSameFolder(one: string, other: string): boolean {
  if (resolve(one) === resolve(other)) return true
  try {
    const [first, second] = [statSync(one), statSync(other)]
    return first.dev === second.dev && first.ino === second.ino
  } catch {
    return false
  }
}

function differences(config: Pick<FixedConfig, 'stateRoot' | 'viewRoot'>, { stateRoot, viewRoot }: Roots): readonly string[] {
  if (config.viewRoot === undefined) return ['view.json says that calls are judged from a copy, and the configuration names no `viewRoot`']
  const named: readonly (readonly [string, string, string])[] = [['stateRoot', stateRoot, config.stateRoot], ['viewRoot', viewRoot, config.viewRoot]]
  return named.filter(([, marked, fixed]) => !isSameFolder(marked, fixed)).map(([name, marked, fixed]) => `view.json names ${marked} as \`${name}\`, and the configuration ${fixed}`)
}

/** Why the marker does not name these folders, or nothing. A machine with no marker has none to hold them against. */
export function markerProblems(marker: ViewMarker, folders: Pick<FixedConfig, 'stateRoot' | 'viewRoot'>): readonly string[] {
  const marked = readMarker(marker)
  if (marked === null) return []
  return 'problem' in marked ? [marked.problem] : differences(folders, marked.roots)
}

const ancestorsOf = (path: string): readonly string[] => {
  const parent = dirname(path)
  return parent === path ? [] : [...ancestorsOf(parent), parent]
}

/** Whether the account may pass through a folder, by its owner, group and mode. Access lists are not read. */
function canPass(folder: string, { uid, gids }: Account): boolean {
  const stat = statSync(folder)
  const bit = stat.uid === uid ? 0o100 : gids.includes(stat.gid) ? 0o010 : 0o001
  return (stat.mode & bit) !== 0
}

/** The session account tells whether a state folder is a team's with a copy by the folders on the way to it, so it has to pass every one above `stateRoot`. */
function wayProblem(stateRoot: string, session: Account | null): readonly string[] {
  if (session === null) return ['the groups of the session account cannot be told']
  try {
    const closed = ancestorsOf(realpathSync(stateRoot)).find((folder) => !canPass(folder, session))
    return closed === undefined ? [] : [`the session account cannot pass through ${closed}, which is above the folder of the states`]
  } catch {
    return [`the way to the folder of the states ${stateRoot} cannot be looked at`]
  }
}

/** The session account reads the copies: as one of their group, through every folder on the way and the folder of the copies itself. */
function reachProblems(viewRoot: string, viewGroup: string | undefined, session: Account | null): readonly string[] {
  // That the account is not known is told once, for the way to the states.
  if (session === null) return []
  const notIn = viewGroup === undefined || session.groups.includes(viewGroup) ? [] : [`the session account is not in the group ${viewGroup}, which reads the copies`]
  try {
    const folder = realpathSync(viewRoot)
    const closed = [...ancestorsOf(folder), folder].find((one) => !canPass(one, session))
    return closed === undefined ? notIn : [...notIn, `the session account cannot pass through ${closed}, on the way to the copies`]
  } catch {
    return [...notIn, `the way to the folder of the copies ${viewRoot} cannot be looked at`]
  }
}

function leftCopies(viewRoot: string, teams: readonly string[]): { readonly lines: readonly string[]; readonly problems: readonly string[] } {
  try {
    const left = readdirSync(viewRoot).toSorted().filter((name) => !teams.includes(name))
    const lines = left.map((name) => `copy ${JSON.stringify(name)}: no team has a state folder of this name; nothing removes it, so remove it by hand once no session of that team runs`)
    return { lines, problems: [] }
  } catch {
    return { lines: [], problems: [`the folder of the copies ${viewRoot} cannot be listed`] }
  }
}

/** Says nothing on a machine that has neither a marker nor a folder of copies in its configuration. */
export function viewReport(config: FixedConfig, { marker, teams, session }: ViewFacts): ViewReport {
  const marked = readMarker(marker)
  if (marked === null && config.viewRoot === undefined) return { isSound: true, lines: [] }
  const way = wayProblem(config.stateRoot, session)
  const reach = config.viewRoot === undefined ? [] : reachProblems(config.viewRoot, config.viewGroup, session)
  const { lines, problems } = marked !== null && config.viewRoot !== undefined ? leftCopies(config.viewRoot, teams) : { lines: [], problems: [] }
  const found = marked === null ? [] : 'problem' in marked ? [marked.problem] : differences(config, marked.roots)
  const all = [...found, ...way, ...reach, ...problems]
  const state = marked === null ? ['copies: not switched on (there is no view.json)'] : all.length === 0 ? ['copies: ok'] : []
  return { isSound: all.length === 0, lines: [...state, ...all.map((problem) => `copies: ${problem}`), ...lines] }
}
