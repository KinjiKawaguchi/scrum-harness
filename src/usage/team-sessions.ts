import type { Config } from '../config.ts'
import { shortRepo } from '../config.ts'
import { sessionNameOf } from '../tickets/ref.ts'
import { baseName, membersBySession, type NameFilter } from './attribution.ts'
import type { UsageIndex } from './index-store.ts'

/** The sessions whose usage is reported under their own name: the TechLead and the members (the people of the team view). */
export const teamNamesOf = (config: Config): ReadonlySet<string> => new Set([config.techlead, ...config.members].map(baseName))

/** The person a machine's ticket sessions are counted under in the team's usage: one for each machine, so that the usage names no ticket and stays as short as the team. */
export const ticketsPerson = (machine: string): string => `tickets@${machine}`

const escaped = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Whether `name` is the name of a session made for a ticket of one of the team's repositories (`app-42`, or `app-42-1a2b3c` beside a repository of the same word):
 * the shape `sessionNameFor` makes. The name is all there is to go by, since the record of a session is dropped when it ends and its usage stays.
 */
export function isTicketSessionName(repos: readonly string[], name: string): boolean {
  return repos.some((repo) => {
    const word = sessionNameOf({ repo: shortRepo(repo), number: 1 }).slice(0, -'-1'.length)
    return new RegExp(`^${escaped(word)}-[1-9][0-9]{0,8}(?:-[0-9a-f]{6})?$`).test(name)
  })
}

/** The sessions whose transcripts are read for the team's usage: the TechLead's, the members', and those of the team's tickets. */
export function usageNamesOf(config: Config): NameFilter {
  const members = teamNamesOf(config)
  return { has: (name) => members.has(name) || isTicketSessionName(config.repos, name) }
}

/** The sessions of the team's tickets alone, for what a machine that is not the node's tells of its usage. */
export const ticketNamesOf = (config: Config): NameFilter => ({ has: (name) => isTicketSessionName(config.repos, name) })

/**
 * Session id → the person its usage is counted under: a member's session under the member, and a ticket session of this machine (`machine`) under
 * `ticketsPerson`. A session of neither is not counted.
 */
export function personsBySession(index: UsageIndex, names: ReadonlyMap<string, string>, config: Config, machine: string): ReadonlyMap<string, string> {
  const members = teamNamesOf(config)
  return new Map([...membersBySession(index, names, usageNamesOf(config))].map(([sessionId, name]) => [sessionId, members.has(name) ? name : ticketsPerson(machine)] as const))
}
