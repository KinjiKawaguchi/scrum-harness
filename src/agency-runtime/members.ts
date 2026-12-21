import { loadSnapshot } from '../board/snapshot.ts'
import { isSameName, teamNamesOf, type Config } from '../config.ts'
import { readMemberSources } from '../members/funding.ts'
import { isPlacedInTeam, readOrg, type OrgReading } from '../members/org-check.ts'
import { memberEntries } from '../members/list-json.ts'
import { reportOf } from '../members/command.ts'
import { readStandby, viewStandby } from '../members/standby.ts'
import type { Ports } from '../ports/index.ts'
import type { Paths } from '../store.ts'
import { readTicketSessions } from '../tickets/sessions.ts'
import type { RuntimeDeps } from './handle.ts'
import type { MemberFact, RuntimeError, TicketSessionFact } from './types.ts'

/**
 * The `members` op (agency#2173): for each member the harness has configured, whether it runs, the funding source of the node it runs on, and whether the lead put it on
 * standby. These four facts and nothing else (the node reads nothing more, and a session's content is never in them); they are the ones of `scrum member list --json`.
 * `source` has a value only while the member runs, and standby is the harness's own, an expired one left out.
 * `tickets` lists the team's running ticket sessions with their ticket, the member each runs as, and its source.
 */
export function members(deps: RuntimeDeps): { readonly result: { readonly members: readonly MemberFact[]; readonly tickets: readonly TicketSessionFact[] } } | { readonly error: RuntimeError } {
  const { p, config, now, ports } = deps
  const sources = readMemberSources(p.memberSources)
  const standby = viewStandby(readStandby(p.memberStandby), loadSnapshot(p), config, now).active
  const entries = memberEntries(config, reportOf(config, ports), sources, standby, new Map())
  const facts = entries.map(({ name, running, source, standby: mark }): MemberFact => ({ name, running, source, standby: mark }))
  return { result: { members: facts, tickets: ticketFacts(config, ports, p) } }
}

/**
 * The ticket sessions that run on this machine (a window of their own, and not handed over), so that the org chart shows each under the member it runs as and not
 * the team's Worker as one agent. A session no member was named for runs as the Worker. None when the team makes no ticket sessions or the host cannot be read.
 */
export function ticketFacts(config: Config, ports: Pick<Ports, 'members'>, p: Pick<Paths, 'ticketSessions' | 'talk'>): readonly TicketSessionFact[] {
  const launch = config.launch
  const worker = launch?.ticket?.agent
  if (launch === undefined || worker === undefined) return []
  const windows = ports.members.windows(launch.tmuxSession) ?? []
  const memberOf = shownMember(config, readOrg(p.talk, config), worker)
  return readTicketSessions(p.ticketSessions)
    .filter((session) => session.isHandedOver !== true && windows.includes(session.name))
    .map((session) => ({ name: session.name, ticket: `${session.ticket.repo}#${session.ticket.number}`, member: memberOf(session.member), source: session.source ?? null }))
}

/**
 * The member a session is shown under. A session's record is a file on the machine, so the member it names is shown only while the definition places it in this
 * team, written as the configuration writes it (`--as alice` and `Alice` are one member); any other session, and every one while the definition cannot be read, is
 * shown under the Worker it runs as.
 */
function shownMember(config: Config, reading: OrgReading, worker: string): (member: string | undefined) => string {
  return (member) => {
    if (member === undefined || !isPlacedInTeam(reading, member)) return worker
    return [...teamNamesOf(config), worker].find((name) => isSameName(name, member)) ?? member
  }
}
