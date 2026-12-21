import { existsSync, opendirSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { makeFinding, type Finding } from '../findings/types.ts'
import { recordedEpic } from './epics.ts'

/** An Epic as `name#number` in lower case, whether it is written with the owner of its repository or without. */
export function epicKey(epic: string): string | null {
  const match = /^(?:[^/#]+\/)?([^/#]+)#(\d+)$/.exec(epic.trim())
  return match === null ? null : `${(match[1] ?? '').toLowerCase()}#${match[2]}`
}

/** The most folders next to a state directory that are taken for the state directories of teams: a folder with more is not one that holds teams (a temporary folder, say), and no team is seen in it. */
const MOST_SIBLINGS = 200

/** The names in a folder, or null when there are more than `most`; a folder with a crowd in it is not read through. */
function namesIn(folder: string, most: number): readonly string[] | null {
  const dir = opendirSync(folder)
  try {
    const names: string[] = []
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      if (names.length >= most) return null
      names.push(entry.name)
    }
    return names
  } finally {
    dir.closeSync()
  }
}

/** The state directories of the other teams on this machine: the folders next to this team's state directory that have a configuration (their paths, in the order of their names); this team's own too when `isIncludingOwn`. */
export function siblingStateDirs(stateDir: string, isIncludingOwn = false): readonly string[] {
  const parent = dirname(resolve(stateDir))
  if (!existsSync(parent)) return []
  const names = namesIn(parent, MOST_SIBLINGS)
  if (names === null) return []
  return names
    .filter((name) => (isIncludingOwn || join(parent, name) !== resolve(stateDir)) && existsSync(join(parent, name, 'config.json')))
    .toSorted()
    .map((name) => join(parent, name))
}

/**
 * The other teams on this machine whose configuration names the same Epic as this team's (`launch.ticket.epic`), found as the folders next to this team's state
 * directory that have a configuration. Teams that keep their state elsewhere are not seen: the rule holds for the teams a lead made with `scrum epic-team create`,
 * which keeps them side by side.
 */
export function teamsSharingEpic(stateDir: string, epic: string | undefined): readonly string[] {
  const mine = epic === undefined ? null : epicKey(epic)
  if (mine === null) return []
  return siblingStateDirs(stateDir)
    .filter((dir) => {
      const theirs = recordedEpic(dir)
      return theirs !== null && epicKey(theirs) === mine
    })
    .map((dir) => basename(dir))
}

/**
 * The Epics that the other teams on this machine name (`launch.ticket.epic` of the folders next to this team's state directory), each as written, once. Work under one of
 * them is for that team's ticket worker to start, not for a member of this team.
 */
export function epicsOfOtherTeams(stateDir: string): readonly string[] {
  return [...new Set(siblingStateDirs(stateDir).flatMap((dir) => recordedEpic(dir) ?? []))].toSorted()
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
