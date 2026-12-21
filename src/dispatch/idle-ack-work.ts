import { loadSnapshot } from '../board/snapshot.ts'
import type { Config } from '../config.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import { readStandby, viewStandby } from '../members/standby.ts'
import { latestAnswers } from '../requests/answered.ts'
import { readRequests } from '../requests/store.ts'
import type { Paths } from '../store.ts'
import { isReader, readerWork } from '../readergate/rules.ts'
import { readReaderRecord } from '../readergate/record.ts'
import { readyFor, readyNamed } from '../team/ready.ts'
import { readTicketSessions } from '../tickets/sessions.ts'
import { workScope } from '../tickets/scope.ts'

/**
 * Why a T-IDLE acknowledgement of `member` is refused, or null: ready work that the member could take waits (what the dispatch would hand to it), and the member
 * is not on standby. An acknowledgement silences the finding that asks the lead to assign work, so it is not for a member while there is work to assign; a member
 * the lead keeps idle on purpose is put on standby, with the reason shown next to the work. The same holds for a reader (`readerGate.readers`) while a green pull
 * request waits for a reader's PASS at its head, which the last read of the code host names. Only a member of the team or a reader is looked at, and nothing is refused when
 * the board copy has not been read.
 */
export function idleAckRefusal(p: Paths, config: Config, member: string, now: Date): string | null {
  const isReaderOfTeam = isReader(config, member)
  if (!config.members.includes(member) && !isReaderOfTeam) return null
  const snapshot = loadSnapshot(p)
  if (snapshot === null) return null
  const requests = readRequests(p)
  const isOnStandby = viewStandby(readStandby(p.memberStandby), snapshot, config, now, latestAnswers(requests), requests).active.some((one) => one.name === member)
  if (isOnStandby) return null
  const ready = config.members.includes(member) ? readyFor(snapshot, member, config, workScope(config, p.dir, readTicketSessions(p.ticketSessions), snapshot)) : []
  const reading = isReaderOfTeam ? readerWork(readReaderRecord(p.readerGate)) : []
  if (ready.length === 0 && reading.length === 0) return null
  const parts = [
    ...(ready.length === 0 ? [] : [`${member} could take ready work: ${readyNamed(snapshot, ready)}`]),
    ...(reading.length === 0 ? [] : [`pull requests wait for the PASS of a reader, and ${member} is one: ${reading.slice(0, 5).join(', ')}`]),
  ]
  return `${parts.join('; ')}. A T-IDLE acknowledgement is not for a member while work waits: assign one with SendMessage, or if the member is kept idle on purpose, say so with ${SCRUM_CLI} member standby ${member} --reason "<why>"`
}
