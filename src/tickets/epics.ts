import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isConfigPath as isPath } from '../paths.ts'
import type { Ports } from '../ports/index.ts'
import { labelOf, type TicketRef } from './ref.ts'

/**
 * Where a ticket's session is made, when each Epic has a team of its own: the team of the ticket's parent Epic (its parent in the tracker's sub-issues), whose state
 * directory is `dir` and the name with `{number}` as the Epic's number. A ticket with no parent stays with the team that was asked, or is refused.
 */
export type EpicsConfig = {
  /** The folder the teams' state directories are in */
  readonly dir: string
  /** The name of an Epic team's state directory, with `{number}` where the Epic's number goes (`epic-{number}`) */
  readonly name: string
  /** What a ticket with no parent becomes: started by the team that was asked (`here`), or refused (`refuse`) */
  readonly orphan: 'here' | 'refuse'
}

export const EPICS_WORDS = 'it takes dir (an absolute path), name (a folder name with {number} in it, epic-{number} for one) and optionally orphan (here or refuse)'

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const KEYS = ['dir', 'name', 'orphan']

/** The most levels above a ticket that are looked at for a team: a task under a story under an Epic. */
const MOST_LEVELS = 5

/** The section as a value of its own type, or null. */
export function parseEpics(raw: unknown): EpicsConfig | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || Object.keys(raw).some((key) => !KEYS.includes(key))) return null
  const { dir, name, orphan } = raw as Record<string, unknown>
  if (!isPath(dir) || typeof name !== 'string' || name.split('{number}').length !== 2 || !NAME.test(name.replace('{number}', '1')) || name.includes('..')) return null
  if (orphan !== undefined && orphan !== 'here' && orphan !== 'refuse') return null
  return { dir, name, orphan: orphan ?? 'here' }
}

/** The state directory of the team of the Epic with this number. */
export const epicTeamDir = (epics: EpicsConfig, number: number): string => join(epics.dir, epics.name.replace('{number}', String(number)))

/**
 * The names of the Epic teams that have a state directory in `epics.dir` (a folder with a configuration in it). It is null when the team has no `epics` or the folder is not on
 * this machine: then which teams are there is not known, which is not the same as none being there.
 */
export function epicTeamNames(epics: EpicsConfig | undefined): readonly string[] | null {
  if (epics === undefined || !existsSync(epics.dir)) return null
  return readdirSync(epics.dir).filter((name) => hasTeam(join(epics.dir, name)))
}

/** A team has a state directory when it has a configuration there. */
const hasTeam = (stateDir: string): boolean => existsSync(join(stateDir, 'config.json'))

/** The Epic a team's configuration says it is for (`launch.ticket.epic`), or null when it says none or cannot be read. */
export function recordedEpic(stateDir: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(stateDir, 'config.json'), 'utf8')) as { launch?: { ticket?: { epic?: unknown } } }
    const epic = raw.launch?.ticket?.epic
    return typeof epic === 'string' ? epic : null
  } catch {
    return null
  }
}

/** Where the ticket is started: by the team that was asked (`here`), or by the team whose state directory this is. Or why it is not started. */
export type Route = { readonly where: 'here' } | { readonly where: 'there'; readonly stateDir: string; readonly epic: string } | { readonly problem: string }

/**
 * The team of the ticket: the first of its ancestors, nearest first, that has a team. A ticket with no parent is the asked team's own or refused, as `orphan` says;
 * one that has a parent but whose ancestors have no team is refused, not given to the asked team, since the work belongs to an Epic that has no team yet.
 */
export function routeTicket(ports: Ports, epics: EpicsConfig, ref: TicketRef, repo: string): Route {
  const ancestors: string[] = []
  let at = { repo, number: ref.number }
  for (let level = 0; level < MOST_LEVELS; level += 1) {
    const parent = ports.ticketTree.parentOf(at.repo, at.number)
    if (parent === null) return { problem: `${labelOf(ref)} is not started: its parent could not be read (${at.repo}#${at.number})` }
    if (parent === 'none') break
    const stateDir = epicTeamDir(epics, parent.number)
    if (hasTeam(stateDir)) {
      const epic = `${parent.repo}#${parent.number}`
      const recorded = recordedEpic(stateDir)
      if (recorded?.toLowerCase() !== epic.toLowerCase()) return { problem: `${labelOf(ref)} is not started: the team in ${stateDir} is ${recorded === null ? 'not recorded as the team of any Epic' : `the team of ${recorded}`}, and the parent of the ticket is ${epic}` }
      return { where: 'there', stateDir, epic }
    }
    ancestors.push(`${parent.repo}#${parent.number}`)
    at = parent
  }
  if (ancestors.length === 0) return epics.orphan === 'here' ? { where: 'here' } : { problem: `${labelOf(ref)} is not started: it has no parent Epic, so no team to start it (launch.ticket.epics.orphan is refuse)` }
  return { problem: `${labelOf(ref)} is not started: its parent ${ancestors.join(', then ')} has no team in ${epics.dir} (named ${epics.name}): create it with \`scrum epic-team create\`` }
}
