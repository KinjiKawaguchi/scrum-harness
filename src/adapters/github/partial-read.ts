import type { Config } from '../../config.ts'
import type { BoardItem } from '../../board/types.ts'
import type { EarlierRead, GraphqlCost, WholeBoard } from '../../ports/index.ts'
import { itemNodeSelection } from './item-node.ts'
import { GithubLimited } from './limit-guard.ts'

/**
 * Reading the finished items of a large board again every few minutes is most of what the harness spends of GraphQL, and they hardly change. A read that has an
 * earlier copy reads the items that are not finished, and the finished ones that were touched since the earlier read, and takes the rest of the finished ones
 * from the copy. Every FULL_READ_MINUTES it reads all of them, which puts right what the filter does not see (an item taken off the board, a title edited).
 */
export const FULL_READ_MINUTES = 60

/** The filter reaches back this far before the earlier read, since the tracker compares dates and not times, and its day may not be ours. */
const OVERLAP_MS = 2 * 86_400_000

/** The items query with a filter (the board's own `query`, the syntax of the web view). It asks for what `itemsQuery` asks for. */
export function filteredItemsQuery(config: Config): string {
  return `query($projectId:ID!, $filter:String!, $endCursor:String){ rateLimit{ cost remaining limit resetAt } node(id:$projectId){ ... on ProjectV2 { items(first:100, after:$endCursor, query:$filter){
    totalCount pageInfo{ hasNextPage endCursor } nodes{ ${itemNodeSelection(config)} } } } } }`
}

/** The status as the filter names it. Null when it cannot be put in a filter, and then every item is read. */
function statusTerm(done: string): string | null {
  return done.trim() === '' || /["\\\n]/.test(done) ? null : `status:"${done}"`
}

/** Whether `earlier` is recent enough, and was a read of every item or built from one, to take the finished items from. */
export function canTakeFinished(config: Config, earlier: EarlierRead | undefined, now: Date): earlier is EarlierRead {
  if (earlier === undefined || statusTerm(config.statuses.done) === null || earlier.board.items.length === 0) return false
  const fullAt = Date.parse(earlier.board.fullReadAt ?? earlier.fetchedAt)
  return !Number.isNaN(fullAt) && now.getTime() - fullAt >= 0 && now.getTime() - fullAt < FULL_READ_MINUTES * 60_000
}

/** The two filters of a partial read: the items that are not finished, and the finished ones updated since the earlier read (as a date). */
export function partialFilters(config: Config, earlier: EarlierRead): { readonly open: string; readonly finished: string } {
  const term = statusTerm(config.statuses.done) ?? ''
  const since = new Date(Date.parse(earlier.fetchedAt) - OVERLAP_MS).toISOString().slice(0, 10)
  return { open: `-${term}`, finished: `${term} updated:>=${since}` }
}

/** The two costs as one: the points added up, and what was left after the later one. */
export function addCosts(first: GraphqlCost | undefined, second: GraphqlCost | undefined): GraphqlCost | undefined {
  if (first === undefined || second === undefined) return second ?? first
  return { ...second, cost: first.cost + second.cost }
}

/**
 * The board from the items that were read and the finished ones of the earlier copy that were not touched since: a finished item that was read, or is not
 * finished any more, is the read one.
 */
export function mergeFinished(read: readonly BoardItem[], earlier: readonly BoardItem[], done: string): readonly BoardItem[] {
  const ids = new Set(read.map((item) => item.itemId))
  return [...read, ...earlier.filter((item) => item.status === done && !ids.has(item.itemId))]
}

export type FilteredRead = (filter: string) => { readonly items: readonly BoardItem[]; readonly cost: GraphqlCost | undefined }

/** The whole board built from two filtered reads and the earlier copy, or null when the tracker refuses the filter (the caller reads every item then). */
export function readPartly(config: Config, earlier: EarlierRead, readFiltered: FilteredRead): Pick<WholeBoard, 'items' | 'cost' | 'fullReadAt'> | null {
  const filters = partialFilters(config, earlier)
  try {
    const open = readFiltered(filters.open)
    // A board with nothing that is not finished is rare, and an empty answer is also what a failed read looks like: read every item then.
    if (open.items.length === 0) return null
    const finished = readFiltered(filters.finished)
    const cost = addCosts(open.cost, finished.cost)
    return {
      items: mergeFinished([...open.items, ...finished.items], earlier.board.items, config.statuses.done),
      ...(cost === undefined ? {} : { cost }),
      fullReadAt: earlier.board.fullReadAt ?? earlier.fetchedAt,
    }
  } catch (error) {
    // A limit is not the tracker refusing the filter: the caller waits, as for any read.
    if (error instanceof GithubLimited) throw error
    return null
  }
}
