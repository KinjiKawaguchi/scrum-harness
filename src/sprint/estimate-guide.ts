import type { Completion } from './completion.ts'

/** Finished issues needed before a guide is worth giving: a few cases say nothing of a tier. */
export const FEWEST_FOR_GUIDE = 5

/** The issues kept at their latest record: an issue sent back and finished again counts once, by its last finish (the checkpoints taken include the earlier part). */
function latestPerIssue(completions: readonly Completion[]): readonly Completion[] {
  const oldestFirst = completions.toSorted((a, b) => a.detectedAt.localeCompare(b.detectedAt))
  return [...new Map(oldestFirst.map((one) => [one.label, one])).values()]
}

const medianOf = (values: readonly number[]): number => {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

const percent = (part: number, whole: number): string => `${Math.round((part / whole) * 100)}%`

/**
 * What the team's finished issues took, by the points they were given, as a guide to an estimate: for each value the count and its share of the issues, the median and
 * range of the checkpoints they took, and how many went over their budget. Null while there are too few finished issues with points and a measured effort to say anything.
 * It says plainly that a share that piles up on one value shows estimates that were not made from the work.
 */
export function estimateGuide(all: readonly Completion[]): string | null {
  const measured = latestPerIssue(all).filter((one) => one.points !== null && one.effort !== null)
  if (measured.length < FEWEST_FOR_GUIDE) return null
  const tiers = [...new Set(measured.map((one) => one.points ?? 0))].toSorted((a, b) => a - b)
  const lines = tiers.map((points) => {
    const group = measured.filter((one) => one.points === points)
    const efforts = group.map((one) => one.effort ?? 0)
    const over = group.filter((one) => one.budget !== null && (one.effort ?? 0) > one.budget).length
    return `${points} ${points === 1 ? 'point' : 'points'}: ${group.length} ${group.length === 1 ? 'issue' : 'issues'} (${percent(group.length, measured.length)}), median ${medianOf(efforts)} checkpoints (${Math.min(...efforts)}-${Math.max(...efforts)}), ${over} over budget`
  })
  return `What the ${measured.length} issues this team finished took, by the points they were given (checkpoints taken, the stopped ones left out):\n${lines.join('\n')}\nUse it to tell what a size means here, not to pick a size: when most issues were given one value, the estimates were not made from the work.`
}
