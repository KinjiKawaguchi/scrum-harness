import type { BoardItem } from '../board/types.ts'
import { isAssignedTo, type Config } from '../config.ts'
import type { Reader, TaskState } from '../notices/task-taken.ts'
import { hasHiddenCharacter } from '../talk/text-rule.ts'
import { sharedTicketAgentOf } from '../tickets/shared-agent.ts'
import type { TicketSession } from '../tickets/sessions.ts'
import type { RuntimeDeps } from './handle.ts'
import { workStatusOf } from './work.ts'

/** Whether the board can take what `setStatus` writes. */
export const canChangeStatus = (deps: Pick<RuntimeDeps, 'ports'>): boolean => deps.ports.writer.canSetStatus === true

/** Whether the board can take what `assign` writes: a name, no one, and the Status of a task that was in progress. */
export const canChangeAssignee = (deps: Pick<RuntimeDeps, 'ports' | 'config'>): boolean => deps.ports.writer.canAssign && canChangeStatus(deps) && deps.config.scripts.clearValue !== undefined

/** A task as the `tickets` answer and `seen` say it, and who is to be told when it is taken. */

export const MOST_ASSIGNEES = 100
const MOST_NAME = 200

/** Whether `seen` can carry a name: 1 to 200 characters, none that hides or reorders text. */
export const isSeenName = (name: string): boolean => name !== '' && [...name].length <= MOST_NAME && !/[\t\n]/.test(name) && !hasHiddenCharacter(name)

export function statusOf(item: BoardItem, config: Config): TaskState['status'] {
  if (item.state === 'CLOSED') return 'done'
  return workStatusOf(item, config) ?? 'backlog'
}

export const stateOf = (item: BoardItem, config: Config): TaskState => ({ status: statusOf(item, config), assignee: item.assignee === null || item.assignee === '' ? null : item.assignee })

/** The names a task may be given to. */
export const assigneesOf = (config: Config): readonly string[] => config.members.filter(isSeenName).slice(0, MOST_ASSIGNEES)

/** The ticket session on record for the item, unless it was handed over (it was asked to exit). */
const sessionOf = (item: BoardItem, sessions: readonly TicketSession[]): TicketSession | undefined =>
  sessions.find((one) => one.isHandedOver !== true && one.ticket.number === item.number && (one.repo === undefined ? item.repo.split('/').at(-1) === one.ticket.repo : one.repo === item.repo))

const isMember = (config: Config, name: string): boolean => name === config.techlead || config.members.includes(name)

/**
 * The agent that holds the item, by the name its session reads notices under, or null when no agent of the team holds it. Where the board shows one assignee for all
 * of the team's ticket sessions, it is the session on record for the task (that assignee's name when there is none, so that the lead hears nobody read it).
 */
export function holderOf(item: BoardItem, config: Config, sessions: readonly TicketSession[]): string | null {
  const { assignee } = stateOf(item, config)
  if (assignee === null) return null
  const shared = sharedTicketAgentOf(config)
  if (shared !== undefined && isAssignedTo(assignee, shared)) return sessionOf(item, sessions)?.name ?? assignee
  const member = [config.techlead, ...config.members].find((name) => isAssignedTo(assignee, name))
  return member ?? null
}

/** The readers of a change that takes a task from `holder`: the holder and the team's lead. */
export const readersOf = (holder: string, config: Config): readonly Reader[] => [{ name: holder, role: 'holder' }, ...(holder === config.techlead ? [] : [{ name: config.techlead, role: 'lead' } as const])]

/** The new holder as a reader, when their session is one that can read it: a member of the team. */
export const newReaderOf = (assignee: string | null, config: Config): readonly Reader[] => (assignee !== null && isMember(config, assignee) ? [{ name: assignee, role: 'newHolder' }] : [])
