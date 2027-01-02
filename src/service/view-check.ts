/**
 * What `check` says of the copies: whether the marker of root and the fixed configuration name the same folders, whether the session account can reach the folder
 * of the states as far as its name, the folder of the copies and the folder the sessions write in, whether the marker names what the hook of such a team needs and
 * root's file for `bin/scrum` agrees with it, and which copies are of no team. Nothing here changes or removes anything.
 */
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileFacts, pathProblem } from '../trust/ownership.ts'
import { readMarker, type Roots } from '../view/location.ts'
import type { ViewMarker } from '../view/marker.ts'
import type { FixedConfig } from './fixed-config.ts'

export type Account = { readonly uid: number; readonly gids: readonly number[]; readonly groups: readonly string[] }

export type ViewFacts = {
  readonly marker: ViewMarker
  /** The names under the folder of the states */
  readonly teams: readonly string[]
  readonly session: Account | null
  /** The number of the service account, which writes the copies */
  readonly service: number | null
}

export type ViewReport = { readonly isSound: boolean; readonly lines: readonly string[] }

type Findings = { readonly problems: readonly string[]; readonly notes: readonly string[] }

const REFUSED = 'each tool call of a team that is judged from a copy is refused where node is asked about it'
const UNTIL_MENDED = 'until it is mended, each tool call on this machine that node is asked about is refused, and the other hooks do and say nothing'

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

/** Whether the folder or file gives the account all of these bits (of `rwx`), by its owner, group and mode. Access lists are not read. */
function gives(path: string, { uid, gids }: Account, bits: number): boolean {
  const stat = statSync(path)
  const shift = stat.uid === uid ? 6 : gids.includes(stat.gid) ? 3 : 0
  return ((stat.mode >> shift) & bits) === bits
}

const canPass = (folder: string, account: Account): boolean => gives(folder, account, 0o1)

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

/** Why the account cannot pass through every folder on the way to a folder and through the folder, or nothing. */
function wayInto(folder: string, session: Account, { named, leadsTo }: { readonly named: string; readonly leadsTo: string }): readonly string[] {
  try {
    const real = realpathSync(folder)
    const closed = [...ancestorsOf(real), real].find((one) => !canPass(one, session))
    return closed === undefined ? [] : [`the session account cannot pass through ${closed}, on the way to ${leadsTo}`]
  } catch {
    return [`the way to ${named} ${folder} cannot be looked at`]
  }
}

/** The session account reads the copies: as one of their group, through every folder on the way and the folder of the copies itself. */
function reachProblems(viewRoot: string, viewGroup: string | undefined, session: Account | null): readonly string[] {
  // That the account is not known is told once, for the way to the states.
  if (session === null) return []
  const notIn = viewGroup === undefined || session.groups.includes(viewGroup) ? [] : [`the session account is not in the group ${viewGroup}, which reads the copies`]
  return [...notIn, ...wayInto(viewRoot, session, { named: 'the folder of the copies', leadsTo: 'the copies' })]
}

/** The hooks read the marker as the session account, and `check` as the service account. */
function markerReach({ path }: ViewMarker, session: Account | null): readonly string[] {
  // That the account is not known is told once, for the way to the states.
  if (session === null) return []
  const way = wayInto(dirname(path), session, { named: 'the folder of view.json', leadsTo: 'view.json' })
  const found = way.length > 0 || gives(path, session, 0o4) ? way : [`the session account cannot read ${path}`]
  return found.map((one) => `${one}: ${UNTIL_MENDED}`)
}

/** The hook believes the copies of root and of the account the marker gives the number of. */
function writerProblems({ serviceUid }: Roots, service: number | null): readonly string[] {
  if (serviceUid === undefined) return [`view.json names no \`serviceUid\`, so ${REFUSED}`]
  return serviceUid === service ? [] : [`view.json names ${serviceUid} as \`serviceUid\`, and the service account is ${service ?? 'not known'}, so ${REFUSED}`]
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The folders in a team's drop folder that its sessions write in. The setup makes each: the hooks cannot, in a folder that is closed to their account. */
const WRITTEN = ['shell-runs', 'auth-refusals', 'identity', 'sessions', 'shown', 'replies', 'log', 'timeline']

/** A hook that cannot write there leaves nothing and says nothing of it. */
function teamDropProblems(folder: string, session: Account | null): readonly string[] {
  if (!isFolder(folder)) return [`the folder ${folder}, which the sessions of a team write in, cannot be found`]
  // That the account is not known is told once, for the way to the states.
  if (session === null) return []
  const way = wayInto(folder, session, { named: 'the folder the sessions write in', leadsTo: 'what the sessions write' })
  if (way.length > 0) return way
  const closed = WRITTEN.filter((name) => !isFolder(join(folder, name)) || !gives(join(folder, name), session, 0o3))
  return closed.length === 0 ? [] : [`in ${folder}, these are not folders the session account can write in: ${closed.join(', ')}`]
}

function dropProblems({ dropRoot }: Roots, teams: readonly string[], session: Account | null): readonly string[] {
  if (dropRoot === undefined) return [`view.json names no \`dropRoot\`, so ${REFUSED}`]
  return teams.flatMap((team) => teamDropProblems(join(dropRoot, team), session))
}

/**
 * `bin/scrum` finds the patterns beside a copy by `view-roots`, root's other file, to start node for fewer calls. Where that names other folders than the marker
 * does, or another account than root can write it, the shell may go by patterns that are not the team's.
 */
function shellRoots({ path: marker, owners }: ViewMarker, { stateRoot, viewRoot }: Roots): Findings {
  const path = join(dirname(marker), 'view-roots')
  const problem = (one: string): Findings => ({ problems: [one], notes: [] })
  try {
    if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return { problems: [], notes: [`there is no ${path}, so each tool call of a team that is judged from a copy starts node`] }
    const untrusted = pathProblem(path, fileFacts, [0, ...owners])
    if (untrusted !== null) return problem(untrusted)
    const [states = '', copies = ''] = readFileSync(path, 'utf8').split('\n')
    return isSameFolder(states, stateRoot) && isSameFolder(copies, viewRoot) ? { problems: [], notes: [] } : problem(`${path} does not name the folders that view.json names`)
  } catch {
    return problem(`${path} cannot be read`)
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

/** What the marker says, held against the configuration and against what the hook and `bin/scrum` of a team that is judged from a copy need. */
function markedFindings(config: FixedConfig, { marker, teams, session, service }: ViewFacts): Findings {
  const marked = readMarker(marker)
  if (marked === null) return { problems: [], notes: [] }
  if ('problem' in marked) return { problems: [`${marked.problem}: ${UNTIL_MENDED}`], notes: [] }
  const { roots } = marked
  const shell = shellRoots(marker, roots)
  return { problems: [...markerReach(marker, session), ...differences(config, roots), ...writerProblems(roots, service), ...dropProblems(roots, teams, session), ...shell.problems], notes: shell.notes }
}

/** Says nothing on a machine that has neither a marker nor a folder of copies in its configuration. */
export function viewReport(config: FixedConfig, facts: ViewFacts): ViewReport {
  const { marker, teams, session } = facts
  const marked = readMarker(marker)
  if (marked === null && config.viewRoot === undefined) return { isSound: true, lines: [] }
  const way = wayProblem(config.stateRoot, session)
  const reach = config.viewRoot === undefined ? [] : reachProblems(config.viewRoot, config.viewGroup, session)
  const { lines, problems } = marked !== null && config.viewRoot !== undefined ? leftCopies(config.viewRoot, teams) : { lines: [], problems: [] }
  const found = markedFindings(config, facts)
  const all = [...found.problems, ...way, ...reach, ...problems]
  const state = marked === null ? ['copies: not switched on (there is no view.json)'] : all.length === 0 ? ['copies: ok'] : []
  return { isSound: all.length === 0, lines: [...state, ...[...all, ...found.notes].map((one) => `copies: ${one}`), ...lines] }
}
