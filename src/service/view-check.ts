/**
 * What `check` says of the copies: whether the marker of root and the fixed configuration name the same folders, whether the session account can reach the folder
 * of the states as far as its name, and which copies are of no team. Nothing here changes or removes anything. It is loaded when `check` runs.
 */
import { readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { readMarker, type Roots } from '../view/location.ts'
import type { ViewMarker } from '../view/marker.ts'
import type { FixedConfig } from './fixed-config.ts'

export type Account = { readonly uid: number; readonly gids: readonly number[] }

export type ViewFacts = {
  readonly marker: ViewMarker
  /** The names under the folder of the states */
  readonly teams: readonly string[]
  readonly session: Account | null
}

export type ViewReport = { readonly isSound: boolean; readonly lines: readonly string[] }

function isSameFolder(one: string, other: string): boolean {
  if (resolve(one) === resolve(other)) return true
  try {
    return realpathSync(one) === realpathSync(other)
  } catch {
    return false
  }
}

function differences(config: FixedConfig, { stateRoot, viewRoot }: Roots): readonly string[] {
  if (config.viewRoot === undefined) return ['view.json says that calls are judged from a copy, and the configuration names no `viewRoot`']
  const named: readonly (readonly [string, string, string])[] = [['stateRoot', stateRoot, config.stateRoot], ['viewRoot', viewRoot, config.viewRoot]]
  return named.filter(([, marked, fixed]) => !isSameFolder(marked, fixed)).map(([name, marked, fixed]) => `view.json names ${marked} as \`${name}\`, and the configuration ${fixed}`)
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
  const { lines, problems } = marked !== null && config.viewRoot !== undefined ? leftCopies(config.viewRoot, teams) : { lines: [], problems: [] }
  const found = marked === null ? [] : 'problem' in marked ? [marked.problem] : differences(config, marked.roots)
  const all = [...found, ...way, ...problems]
  const state = marked === null ? ['copies: not switched on (there is no view.json)'] : all.length === 0 ? ['copies: ok'] : []
  return { isSound: all.length === 0, lines: [...state, ...all.map((problem) => `copies: ${problem}`), ...lines] }
}
