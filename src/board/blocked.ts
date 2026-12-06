import type { Config } from '../config.ts'
import type { BoardItem } from './types.ts'

/**
 * Whether an item is blocked, for taking it and for handing it over. A reason other than `reasonNone` says it is. An empty reason says nothing is known,
 * not that it is blocked, so it does not (taking the item writes the reason `reasonNone`); only on a board that has a Status for blocked (`blockedStatus`)
 * does an empty reason in that Status count as blocked.
 */
export function isBlocked(item: Pick<BoardItem, 'reason' | 'status'>, config: Config): boolean {
  const isEmpty = item.reason === null || item.reason === ''
  if (!isEmpty) return item.reason !== config.reasonNone
  return config.blockedStatus !== undefined && item.status === config.blockedStatus
}
