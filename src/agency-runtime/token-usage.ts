import { localMachine } from '../tickets/start.ts'
import { placementOf } from '../tickets/machines.ts'
import { readRemoteReports } from '../tickets/remote-report.ts'
import { sessionNames } from '../usage/attribution.ts'
import { readIndex } from '../usage/index-store.ts'
import { isIndexStale } from '../usage/run.ts'
import { summarize } from '../usage/summary.ts'
import { personsBySession } from '../usage/team-sessions.ts'
import { remoteTicketUsage, withRemoteUsage } from '../usage/ticket-usage.ts'
import { usageOffsetMinutes } from './config.ts'
import type { RuntimeDeps } from './handle.ts'
import type { RuntimeError, TokenUsage, TokenUsageRequest } from './types.ts'

const fail = (status: number, message: string): { readonly error: RuntimeError } => ({ error: { status, message } })

/**
 * Token use of the team by day and person, from the index of the agents' transcripts: the members' sessions and the team's ticket sessions of this machine, and
 * the ticket sessions of every other machine of the team as their last reports tell. The index is read again in the background when it is stale, so a call never
 * waits for the transcripts; it answers from what the index holds. 404 means the team has no usage; 503, that a machine that runs its ticket sessions has not
 * told what they spent, so that the node counts the team's spend as not known rather than as less than it is.
 */
export function tokenUsage(request: TokenUsageRequest, deps: RuntimeDeps): { readonly result: TokenUsage } | { readonly error: RuntimeError } {
  const { p, config, now, ports } = deps
  const index = readIndex(p.usageIndex)
  if (index === null || isIndexStale(p, now)) deps.spawnUsageIndex()
  if (index === null) return fail(503, 'the token usage has not been read yet; reading it was started')
  const machine = deps.machine ?? localMachine()
  const remote = remoteTicketUsage(config, readRemoteReports(p.remoteTicketSessions), now, machine)
  if ('problem' in remote) return fail(503, remote.problem)
  const memberOf = personsBySession(index, sessionNames(p, ports.transcripts), config, placementOf(machine, config.launch?.ticket?.machines ?? {}).name)
  if (memberOf.size === 0 && remote.length === 0) return fail(404, 'no session of this team has recorded usage')
  const { byDay, byPerson } = withRemoteUsage(summarize({ index, memberOf, days: request.days, now, offsetMinutes: usageOffsetMinutes(config) }), remote)
  return { result: { org: request.org, team: request.team, days: request.days, generatedAt: now.toISOString(), byDay, byPerson } }
}
