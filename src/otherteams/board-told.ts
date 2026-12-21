import { join } from 'node:path'
import { sharedDir } from '../board/shared.ts'
import type { Finding } from '../findings/types.ts'
import type { BoardSource } from '../ports/index.ts'
import { onceUnderLock, readJson, writeJson } from '../store.ts'

/** The findings of the board that a team of the machine told the lead, by what they say, with when a team last saw each (an ISO time). */
type Ledger = Readonly<Record<string, string>>

/** How long a told finding stands after a team last saw it: one that is gone this long and comes back is told again. */
export const BOARD_TOLD_KEPT_MS = 30 * 60_000

/**
 * The sprint rules read the points and the Status of the board's items, which the teams that read the same board copy see alike: an overrun of an issue, or an issue with no
 * points, is the same for each of them. Their words carry the effort each team counted, which may differ by a checkpoint, so they are known by their key alone.
 */
const SPRINT_RULES: ReadonlySet<string> = new Set(['S-POINTS-OVER', 'S-POINTS-MISSING', 'S-POINTS-INVALID', 'S-CHECKPOINT'])

/** The rules whose name starts with `B-` read the board and nothing a team keeps, so every team that reads the same board copy raises the same one; the sprint rules are the same for them too. */
const isBoardFinding = (finding: Finding): boolean => finding.rule.startsWith('B-') || SPRINT_RULES.has(finding.rule)

const idOf = (finding: Finding): string => (SPRINT_RULES.has(finding.rule) ? finding.key : `${finding.key}\n${finding.message}`)

/** The file the teams that read the same board copy keep what they told in, or null when the board is not shared. */
export const boardToldPath = (board: BoardSource, directory: string | null = sharedDir()): string | null =>
  board.shared === undefined || directory === null ? null : join(directory, `told-${board.shared.key}.json`)

/**
 * Runs `work` with what the other teams of the machine that read the same board copy told already: `isToldByOthers(finding)` is true for a finding of the board that a team
 * told within `BOARD_TOLD_KEPT_MS`, with the same words. Team findings (any rule not starting with `B-`) are the team's own and are never covered. `record(sent)` notes
 * the board findings this team told, so the next team's refresh finds them there. All of it is under a lock, so two teams that refresh at once do not both tell. A finding
 * of the board that a team still sees keeps its note fresh. Null when another team's refresh holds the record: the team tries again at its next one.
 */
export function underBoardTold<T>(
  path: string | null,
  current: readonly Finding[],
  now: Date,
  work: (isToldByOthers: (finding: Finding) => boolean, record: (sent: readonly Finding[]) => void) => T,
): T | null {
  if (path === null) return work(() => false, () => undefined)
  return onceUnderLock(path, () => {
    const stored = Object.entries(readJson<Ledger>(path, {})).filter(([, at]) => now.getTime() - Date.parse(at) <= BOARD_TOLD_KEPT_MS)
    const before = new Map(stored)
    const entries = new Map(stored)
    const stamp = now.toISOString()
    for (const finding of current) if (isBoardFinding(finding) && before.has(idOf(finding))) entries.set(idOf(finding), stamp)
    const result = work(
      (finding) => isBoardFinding(finding) && before.has(idOf(finding)),
      (sent) => sent.filter(isBoardFinding).forEach((finding) => entries.set(idOf(finding), stamp)),
    )
    writeJson(path, Object.fromEntries(entries))
    return result
  })
}
