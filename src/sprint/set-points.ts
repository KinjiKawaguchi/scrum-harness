import { SCRUM_CLI } from '../cli-path.ts'
import type { Flags } from '../cli-commands.ts'
import { shortRepo, type Config } from '../config.ts'
import { recordBoardWrite } from '../board/write-through.ts'
import { parseRef } from '../board/parse-ref.ts'
import { label } from '../board/rules.ts'
import { loadSnapshot } from '../board/snapshot.ts'
import type { Ports } from '../ports/index.ts'
import type { Paths } from '../store.ts'

/** The longest a basis may be: one line that says why the number, not an essay. */
export const MOST_BASIS_CHARACTERS = 300

/** The words of the comment that carries the basis of an estimate. */
export const basisComment = (points: number, basis: string): string => `Points: ${points}\n\nBasis: ${basis}`

/** `scrum points set <repo#N> <points> --basis "<one line>"`: the usage a refusal ends with. */
export const setPointsUsage = (config: Config): string => {
  const tiers = Object.keys(config.sprint?.pointBudgets ?? {}).join(', ')
  return `${SCRUM_CLI} points set <repo>#<number> <points> --basis "<one line: why this number>" (points: one of ${tiers})`
}

function basisOf(flags: Flags): string | null {
  const text = typeof flags.basis === 'string' ? flags.basis.replace(/\s+/g, ' ').trim() : ''
  return text === '' || text.length > MOST_BASIS_CHARACTERS ? null : text
}

/**
 * `scrum points set`: writes an item's story points into the board's points field and the basis as a comment of the issue, so that the estimate and why it was made
 * stay with the issue. The number must be one of the tiers of `sprint.pointBudgets`; the basis is required, one line. Returns the text to print.
 */
export function setPointsCommand(p: Paths, config: Config, ports: Ports, positional: readonly string[], flags: Flags, now: Date): string {
  const sprint = config.sprint
  if (sprint === undefined) return 'there is no sprint section in the configuration, so there are no story points'
  const usage = setPointsUsage(config)
  const ref = parseRef(positional[1] ?? '', config)
  const points = Number(positional[2])
  const basis = basisOf(flags)
  const isBareNumber = /^\d+$/.test(positional[1] ?? '') && config.repos.length > 1
  if (ref === null || isBareNumber) return `name the issue with its repository. ${usage}`
  if (!(String(points) in sprint.pointBudgets)) return `${positional[2] ?? ''} is not one of the tiers (${Object.keys(sprint.pointBudgets).join(', ')}). ${usage}`
  if (basis === null) return `give the basis in one line of at most ${MOST_BASIS_CHARACTERS} characters. ${usage}`
  const snapshot = loadSnapshot(p)
  if (snapshot === null) return `the board has not been read yet; run ${SCRUM_CLI} refresh`
  const item = snapshot.items.find((one) => one.repo === ref.repo && one.number === ref.number)
  if (item === undefined) return `${shortRepo(ref.repo)}#${ref.number} is not in this team's part of the board copy (run ${SCRUM_CLI} refresh if it was added just now)`
  const { setPoints } = ports.writer
  if (setPoints === undefined) return 'this board cannot be given story points from here'
  try {
    setPoints(item, points)
  } catch (error) {
    return `could not write the points of ${label(item)}: ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`
  }
  recordBoardWrite(p, ports.board, snapshot, [{ kind: 'set-points', label: label(item), points }], config, now)
  const comment = commentOf(ports, item, points, basis)
  return `${label(item)}: ${points} points${comment}`
}

/** The basis put on the issue; a failure does not undo the points, and is said so the person can write the comment by hand. */
function commentOf(ports: Ports, item: Parameters<Ports['issues']['addComment']>[0], points: number, basis: string): string {
  try {
    ports.issues.addComment(item, basisComment(points, basis))
    return ', with the basis written on the issue'
  } catch (error) {
    return `. The basis could not be written on the issue (${(error instanceof Error ? error.message : String(error)).slice(0, 200)}): write it as a comment, "${basisComment(points, basis).replace(/\n+/g, ' ')}"`
  }
}
