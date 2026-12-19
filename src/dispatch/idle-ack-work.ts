import { loadSnapshot } from '../board/snapshot.ts'
import type { Config } from '../config.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import { readStandby, viewStandby } from '../members/standby.ts'
import { latestAnswers } from '../requests/answered.ts'
import { readRequests } from '../requests/store.ts'
import type { Paths } from '../store.ts'
import { readyFor, readyNamed } from '../team/ready.ts'

/**
 * Why a T-IDLE acknowledgement of `member` is refused, or null: ready work that the member could take waits (what the dispatch would hand to it), and the member
 * is not on standby. An acknowledgement silences the finding that asks the lead to assign work, so it is not for a member while there is work to assign; a member
 * the lead keeps idle on purpose is put on standby, with the reason shown next to the work. Only a member of the team is looked at, and nothing is refused when
 * the board copy has not been read.
 */
export function idleAckRefusal(p: Paths, config: Config, member: string, now: Date): string | null {
  if (!config.members.includes(member)) return null
  const snapshot = loadSnapshot(p)
  if (snapshot === null) return null
  const isOnStandby = viewStandby(readStandby(p.memberStandby), snapshot, config, now, latestAnswers(readRequests(p))).active.some((one) => one.name === member)
  if (isOnStandby) return null
  const ready = readyFor(snapshot, member, config)
  if (ready.length === 0) return null
  return `${member} could take ready work: ${readyNamed(snapshot, ready)}. A T-IDLE acknowledgement is not for a member while work waits: assign one with SendMessage, or if the member is kept idle on purpose, say so with ${SCRUM_CLI} member standby ${member} --reason "<why>"`
}
