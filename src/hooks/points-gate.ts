import { label } from '../board/rules.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import type { Config } from '../config.ts'
import type { TicketSession } from '../tickets/sessions.ts'
import { allCommands, effective } from './command-reach.ts'
import { nameOf } from './disk-names.ts'
import { gitSubcommand } from './git-commands.ts'
import { heldGhAction } from './gh-held.ts'
import { withInputGiven } from './given-by-input.ts'
import { inEitherReading } from './shell-escapes.ts'
import { setPointsUsage } from '../sprint/set-points.ts'

/** The `git` subcommands that put the session's work out of its worktree or into the history. */
const HELD_GIT = new Set(['commit', 'push'])

/** The held `git` subcommand a command runs, or null. */
function heldGit(words: readonly string[]): string | null {
  const [program = '', ...rest] = effective(words)
  if (nameOf(program) !== 'git') return null
  const sub = gitSubcommand(rest)
  return sub !== null && HELD_GIT.has(sub.name) ? `git ${sub.name}` : null
}

const firstFound = (found: readonly (string | null)[]): string | null => found.find((one) => one !== null) ?? null

/**
 * What a command line does that the gate holds: a commit, a push, the opening of a pull request, or the hand-over label put on one. The calls of `gh` are found as the owner rule
 * finds them: in each way a shell may read the line, and in a text that a shell reads from its input.
 */
function heldAction(command: string, handoffLabel: string | undefined): string | null {
  const inGit = firstFound(allCommands(command).map((one) => heldGit(one.words)))
  if (inGit !== null) return inGit
  return inEitherReading(() => firstFound(withInputGiven(allCommands(command)).map((one) => heldGhAction(one, handoffLabel))), (found) => found !== null)
}

/** The board item of the session's ticket, in the board copy. The copy names the repository in full, the session's record may name it short. */
function itemOf(session: TicketSession, snapshot: Snapshot): BoardItem | undefined {
  return snapshot.items.find((item) => item.kind === 'issue' && item.number === session.ticket.number && (item.repo === session.repo || item.repo === session.ticket.repo || item.repo.endsWith(`/${session.ticket.repo}`)))
}

/**
 * Why a ticket session's commit, push, pull request or hand-over is held, or null. The ticket's board item has no story points while the team has a `sprint` section:
 * the session estimates first (`scrum points set`), and the work after it is measured against that number. Held only for the commands that put work out; reading,
 * editing files and running tests are not, and neither is anything when the board copy does not have the ticket (the session could not set its points) or when the
 * item has a number that is not a tier (S-POINTS-INVALID names that).
 */
export function pointsGateReason(command: string, session: TicketSession | undefined, snapshot: Snapshot | null, config: Config): string | null {
  if (session === undefined || snapshot === null || config.sprint === undefined) return null
  const item = itemOf(session, snapshot)
  if (item === undefined || (item.points !== null && item.points !== undefined)) return null
  const held = heldAction(command, config.launch?.ticket?.handoffLabel)
  if (held === null) return null
  return `${held} is held: ${label(item)} has no story points yet. Estimate it now, from the ticket and the code you have read, and write the basis: ${setPointsUsage(config)}. That writes the board's ${config.sprint.pointsField} field and a comment on the issue with the basis. Pick the tier the work needs and say why; a number chosen for lack of a reason is not an estimate. Then run the command again (${SCRUM_CLI} points shows the list)`
}
