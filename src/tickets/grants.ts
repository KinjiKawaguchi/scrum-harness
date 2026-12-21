import { basename } from 'node:path'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { GrantRead, Ports } from '../ports/index.ts'
import { talkOf } from '../agency-runtime/config.ts'
import { orgUnitOf } from '../members/org-check.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import { readJson, writeJson } from '../store.ts'
import type { MadeKey } from './grant-file.ts'

/** What the node last listed of the grants of agent keys, and when. */
export type GrantRecord = { readonly at: string; readonly grants: readonly GrantRead[] }

/** A Worker whose key stops working within this many days is told about while there is time to have a new one granted. */
export const WARN_DAYS = 14

const isGrant = (value: unknown): value is GrantRead =>
  typeof value === 'object' && value !== null && ['fingerprint', 'team', 'agent', 'state', 'expiresAt'].every((key) => typeof (value as Record<string, unknown>)[key] === 'string')

export function readGrantRecord(path: string): GrantRecord | null {
  const stored = readJson<unknown>(path, null) as { at?: unknown; grants?: unknown } | null
  return stored !== null && typeof stored.at === 'string' && Array.isArray(stored.grants) && stored.grants.every(isGrant) ? { at: stored.at, grants: stored.grants } : null
}

/** Asks the node for its grants and keeps the answer. Returns why it could not, and then keeps what it had. Null when the team has no `launch.ticket.grants`, or it worked. */
export function refreshGrants(ports: Ports, path: string, now: Date): string | null {
  if (ports.grants === null) return null
  try {
    writeJson(path, { at: now.toISOString(), grants: ports.grants.list() } satisfies GrantRecord)
    return null
  } catch (error) {
    return (error instanceof Error ? error.message : String(error)).slice(0, 300)
  }
}

const DAY_MS = 86_400_000

/** The team a grant is for, as the node lists it (`org/team`), and the Worker's name compared without case. */
const isOfTeam = (grant: GrantRead, org: string | undefined, team: string | null, worker: string): boolean =>
  org !== undefined && team !== null && grant.team === `${org}/${team}` && grant.agent.toLowerCase() === worker.toLowerCase()

/**
 * M-WORKER-KEY-EXPIRES: a key granted to the team's ticket Worker that works and stops working within `WARN_DAYS` days, one finding for each grant, named by its
 * fingerprint and the machine it was made on when `create`'s grant file says. Medium: the sessions that use the key can no longer reach the node's tools the day it
 * stops, and a grant takes a person to make (a key, a check, the node owner's command). A grant of the same agent name in another team is not this team's.
 */
export function lintWorkerKeys(record: GrantRecord | null, config: Config, now: Date, made: readonly MadeKey[] = []): readonly Finding[] {
  const worker = config.launch?.ticket?.agent
  if (record === null || worker === undefined) return []
  const org = talkOf(config)?.org
  const team = orgUnitOf(config)
  return record.grants
    .filter((grant) => isOfTeam(grant, org, team, worker) && grant.state === 'active' && (Date.parse(grant.expiresAt) - now.getTime()) / DAY_MS <= WARN_DAYS)
    .map((grant) => {
      const days = (Date.parse(grant.expiresAt) - now.getTime()) / DAY_MS
      const machine = made.find((key) => key.fingerprint === grant.fingerprint)?.machine
      return makeFinding({
        rule: 'M-WORKER-KEY-EXPIRES',
        subject: grant.fingerprint,
        severity: 'medium',
        message: `The key ${grant.fingerprint} of ${worker}${machine === undefined ? '' : `, made on ${machine},`} ${days <= 0 ? 'stopped working' : 'stops working'} at ${grant.expiresAt}${days <= 0 ? '' : ` (in ${Math.floor(days)} days)`}`,
        fix: `On ${machine ?? 'the machine the key is made on'}: \`${SCRUM_CLI} epic-team rotate-key ${team ?? '<team>'} --from <the addresses its calls come from>${machine === undefined ? '' : ` --machine ${machine}`}\` prints the steps that make a new key, grant it, point the team's configuration at it, send a test message and end the old grant ${grant.fingerprint}; the node's owner runs them (the old grant alone is ended with \`agency agent-key revoke ${grant.fingerprint}\`)`,
      })
    })
}

/**
 * M-WORKER-KEY-ORPHAN: a grant that works for a Worker of an Epic's team (a team of this org named as `launch.ticket.epics.name` names them) whose state directory is
 * gone. When the folder of the Epic teams is not on this machine (`teamsPresent` is null), or the node is on another machine (`isNodeElsewhere`), it says nothing: it cannot tell which teams are gone. A grant should end with the team that used it; the node keeps accepting the key until it expires.
 */
/**
 * Whether the node whose grants are listed runs on another machine: the team names a machine for its node (`launch.ticket.nodeMachine`), or the program that lists the grants
 * is `ssh` (the node's program is run over ssh). The folders of this machine say nothing of which teams of such a node are gone: they are on the node's machine.
 */
export const isNodeElsewhere = (config: Config): boolean => {
  const ticket = config.launch?.ticket
  return ticket?.nodeMachine !== undefined || basename(ticket?.grants?.command[0] ?? '') === 'ssh'
}

export function lintOrphanGrants(record: GrantRecord | null, config: Config, teamsPresent: readonly string[] | null): readonly Finding[] {
  const epics = config.launch?.ticket?.epics
  const org = talkOf(config)?.org
  if (record === null || teamsPresent === null || epics === undefined || org === undefined || isNodeElsewhere(config)) return []
  const [before = '', after = ''] = epics.name.split('{number}')
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const shape = new RegExp(`^${escape(before)}[1-9][0-9]*${escape(after)}$`)
  return record.grants
    .filter((grant) => grant.state === 'active' && grant.team.startsWith(`${org}/`) && shape.test(grant.team.slice(org.length + 1)) && !teamsPresent.includes(grant.team.slice(org.length + 1)))
    .map((grant) =>
      makeFinding({
        rule: 'M-WORKER-KEY-ORPHAN',
        subject: grant.fingerprint,
        severity: 'medium',
        message: `The key ${grant.fingerprint} of ${grant.agent} is granted for the team ${grant.team}, which has no state directory in ${epics.dir}`,
        fix: `Have the node's owner end the grant: \`agency agent-key revoke ${grant.fingerprint}\``,
      }),
    )
}
