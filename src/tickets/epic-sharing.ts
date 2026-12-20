import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { makeFinding, type Finding } from '../findings/types.ts'
import { recordedEpic } from './epics.ts'

/** An Epic as `name#number` in lower case, whether it is written with the owner of its repository or without. */
export function epicKey(epic: string): string | null {
  const match = /^(?:[^/#]+\/)?([^/#]+)#(\d+)$/.exec(epic.trim())
  return match === null ? null : `${(match[1] ?? '').toLowerCase()}#${match[2]}`
}

/**
 * The other teams on this machine whose configuration names the same Epic as this team's (`launch.ticket.epic`), found as the folders next to this team's state
 * directory that have a configuration. Teams that keep their state elsewhere are not seen: the rule holds for the teams a lead made with `scrum epic-team create`,
 * which keeps them side by side.
 */
export function teamsSharingEpic(stateDir: string, epic: string | undefined): readonly string[] {
  const mine = epic === undefined ? null : epicKey(epic)
  const parent = dirname(resolve(stateDir))
  if (mine === null || !existsSync(parent)) return []
  return readdirSync(parent)
    .filter((name) => join(parent, name) !== resolve(stateDir) && existsSync(join(parent, name, 'config.json')))
    .filter((name) => {
      const theirs = recordedEpic(join(parent, name))
      return theirs !== null && epicKey(theirs) === mine
    })
    .toSorted()
}

/** Whether the team starts ticket sessions by the Epic it was made for (`launch.ticket.epic`) and has no `epics` to route by. */
export const isTeamOfOneEpic = (ticket: { readonly epic?: string; readonly epics?: unknown }): boolean => ticket.epic !== undefined && ticket.epics === undefined

/**
 * M-TICKET-EPIC-SHARED: another team on this machine names the same Epic as this team's, so both would start sessions for the same children. High: neither starts a
 * ticket by itself until the configuration of one is made right, since two sessions on one ticket would collide. It goes away when only one team names the Epic.
 */
export function lintTicketEpicShared(stateDir: string, ticket: { readonly epic?: string; readonly epics?: unknown } | undefined): readonly Finding[] {
  if (ticket === undefined || !isTeamOfOneEpic(ticket)) return []
  const others = teamsSharingEpic(stateDir, ticket.epic)
  if (others.length === 0) return []
  return [
    makeFinding({
      rule: 'M-TICKET-EPIC-SHARED',
      subject: basename(resolve(stateDir)),
      severity: 'high',
      message: `The team names ${ticket.epic} as its Epic, and so does ${others.join(', ')} on this machine, so no team starts a ticket session of that Epic by itself`,
      fix: `Make launch.ticket.epic of the teams that do not belong to it name their own Epic (the one a team of an Epic is made for is the one it works under), in the configuration of ${others.join(', ')} or of this team`,
    }),
  ]
}
