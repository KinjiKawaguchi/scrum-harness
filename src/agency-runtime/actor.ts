import { teamNamesOf, type Config } from '../config.ts'
import { isReservedName } from '../requests/model.ts'
import type { RuntimeError } from './types.ts'

/**
 * The participant that acts through an op an agent calls (`ask`, `reply`, `talkReply`): the lead or a member of this team. The owner, the board and the
 * unverified mark are names of a person or the board, never of a session, so they are refused (403), and a name the team does not have is a 404.
 */
export function actorProblem(config: Config, from: string): RuntimeError | null {
  if (isReservedName(from)) return { status: 403, message: 'from names a person or the board, not a participant of the team' }
  return teamNamesOf(config).includes(from) ? null : { status: 404, message: 'no such participant in this team' }
}
