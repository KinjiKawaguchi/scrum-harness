/** How many of the estimated items were given each value of points: `{ '3': 7, '5': 2 }`. */
export type PointsSpread = Readonly<Record<string, number>>

/** The spread of the points of items; items with no points are not counted. */
export function pointsSpread(items: readonly { readonly points: number | null }[]): PointsSpread {
  const counts = new Map<number, number>()
  for (const item of items) if (item.points !== null) counts.set(item.points, (counts.get(item.points) ?? 0) + 1)
  return Object.fromEntries([...counts].toSorted(([a], [b]) => a - b).map(([points, count]) => [String(points), count]))
}

const total = (spread: PointsSpread): number => Object.values(spread).reduce((sum, count) => sum + count, 0)

/** The share of the estimated items that were given one value, 0 to 1; 0 when there are none. */
export const shareOf = (spread: PointsSpread, points: number): number => (total(spread) === 0 ? 0 : (spread[String(points)] ?? 0) / total(spread))

/** `1 point: 2 (18%), 3 points: 7 (64%)`: how the estimates are spread, so that a value that most of them were given shows. Null when nothing is estimated. */
export function spreadText(spread: PointsSpread): string | null {
  const all = total(spread)
  if (all === 0) return null
  return Object.entries(spread).map(([points, count]) => `${points} ${points === '1' ? 'point' : 'points'}: ${count} (${Math.round((count / all) * 100)}%)`).join(', ')
}
