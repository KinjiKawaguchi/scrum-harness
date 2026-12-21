import { itemsByRef } from '../board/priority.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import type { OwnerRequest } from '../requests/types.ts'
import type { MemberState } from '../team/types.ts'
import { EMPTY_DONE_TIMES, type DoneTimes } from './done-at.ts'
import { epicForecasts, epicRefsOf } from './epics.ts'
import { peopleOf } from './people.ts'
import { waitingRequestsOf } from './requests.ts'
import type { PersonStatus, TeamView } from './types.ts'
import { workItems } from './work.ts'

export type ViewInput = {
  readonly org: string
  readonly team: string
  readonly label: string
  readonly config: Config
  readonly snapshot: Snapshot
  readonly members: readonly MemberState[]
  /** The team's ticket worker, when it runs ticket sessions (`launch.ticket`) */
  readonly ticketWorker?: PersonStatus
  /** The members that are ticket Workers (`dispatch.as`, the members of the areas), by what their tickets' sessions do: they have no resident session of their own name */
  readonly workers?: readonly PersonStatus[]
  /** The requests the team filed (see src/requests) */
  readonly stored: readonly OwnerRequest[]
  readonly now: Date
  /** When items reached done, as the refresh saw it. Without it only the tracker's own times are used */
  readonly doneTimes?: DoneTimes
  /** The node asked for the requests of the team's turn too (`teamTurn` of the view call). Without it the view lists only what waits for an answer */
  readonly teamTurn?: boolean
}

/**
 * The team as a TeamView. `generatedAt` is when the board was read, so a client can tell that a quiet harness is stale.
 * People and the work list are from the board (the work list leaves out finished items that are closed); the requests are the ones the team filed.
 */
export function buildTeamView(input: ViewInput): TeamView {
  const { config, snapshot, members, stored, now } = input
  const doneTimes = input.doneTimes ?? EMPTY_DONE_TIMES
  const items: readonly BoardItem[] = snapshot.items
  // What waits for an answer is all that the people's states and the owner's line are about, whichever requests the view lists.
  const waiting = waitingRequestsOf(stored)
  const requests = input.teamTurn === true ? waitingRequestsOf(stored, true) : waiting
  return {
    org: input.org,
    team: input.team,
    label: input.label,
    generatedAt: new Date(snapshot.fetchedAt).toISOString(),
    people: peopleOf(members, items, waiting, config, now, [...(input.ticketWorker === undefined ? [] : [input.ticketWorker]), ...(input.workers ?? [])]),
    requests,
    work: workItems(items, config, snapshot.fetchedAt, epicRefsOf(items), doneTimes, itemsByRef(items)),
    epics: epicForecasts(items, config, doneTimes, now),
  }
}
