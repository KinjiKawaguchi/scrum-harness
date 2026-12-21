import { SCRUM_CLI } from '../cli-path.ts'
import { shortRepo, type Config } from '../config.ts'
import type { Flags } from '../cli-commands.ts'
import type { AddedIssue, Ports } from '../ports/index.ts'
import type { Paths } from '../store.ts'
import { parseRef } from './parse-ref.ts'
import { label } from './rules.ts'
import { loadSnapshot, saveSnapshot } from './snapshot.ts'
import { moveToDoingAlone, releaseItem, takeItem } from './take.ts'
import type { BoardItem } from './types.ts'

/** The member who runs the command: `--as`, else the name the session was started under (`SCRUM_NAME`). */
function memberOf(flags: Flags): string | null {
  const named = typeof flags.as === 'string' ? flags.as.trim() : ''
  const fromEnvironment = process.env.SCRUM_NAME?.trim() ?? ''
  return named !== '' ? named : fromEnvironment !== '' ? fromEnvironment : null
}

/** The board item of an issue that was just added to the board, as the copy holds it until the next read: Backlog, no assignee, this team's value (or what the board held of an issue that was on it with no team). */
const rowOf = (config: Config, repo: string, number: number, added: AddedIssue): BoardItem => ({
  itemId: added.itemId, kind: 'issue', repo, number, title: added.title, state: 'OPEN', author: added.author, status: added.existing?.status ?? config.statuses.backlog,
  reason: added.existing === undefined ? config.reasonNone : added.existing.reason, since: null, owner: null, assignee: added.existing?.assignee ?? null,
  ...(config.team === undefined ? {} : { team: config.team.value }),
})

/**
 * What to say of an issue that is on the board but not in this team's part of the copy. One with another team's value is that team's, and a refresh does not change it: the text
 * names the value and the way to hand it over. One with this team's value is not in a copy that is older than the board, which a refresh brings up to date.
 */
function onBoardText(config: Config, name: string, team: string | null): string {
  const mine = config.team?.value
  const head = `not taken: ${name} is on the board already, but not in this team's part of the copy`
  if (team === null || team === mine) return `${head} (added since the last read): run ${SCRUM_CLI} refresh`
  return `${head}: its ${config.team?.field ?? 'team'} is "${team}", not this team's${mine === undefined ? '' : ` ("${mine}")`}, and a refresh does not change that. Ask that team, or hand it over with ${SCRUM_CLI} board move ${name} --team "${mine ?? '<team>'}" and then take it`
}

/** The row to put in the copy for an issue the copy lacks: null when the board cannot add one from here; the text to print when the issue is on the board already or is not open. */
function addedRow(config: Config, ports: Ports, ref: { readonly repo: string; readonly number: number }): BoardItem | string | null {
  const { addNewToBoard } = ports.writer
  if (addNewToBoard === undefined) return null
  const label_ = `${shortRepo(ref.repo)}#${ref.number}`
  try {
    const added = addNewToBoard(ref.repo, ref.number)
    if (typeof added === 'object' && 'onBoard' in added) return onBoardText(config, label_, added.onBoard.team)
    if (added === 'not-open' || added === 'not-issue') return `not taken: ${label_} is ${added === 'not-issue' ? 'a pull request, not an issue' : 'not an open issue'}`
    return rowOf(config, ref.repo, ref.number, added)
  } catch (error) {
    return `could not add ${label_} to the board: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`
  }
}

/** What the board holds as the assignee of `item` right now, read from the board itself. Undefined when it cannot be read or the item is not in what was read. */
function assigneeOnBoard(ports: Ports, item: BoardItem, now: Date): string | null | undefined {
  try {
    const held = ports.board.fetchSnapshot(now).items.find((one) => one.repo === item.repo && one.number === item.number)
    return held === undefined ? undefined : held.assignee === '' ? null : held.assignee
  } catch {
    return undefined
  }
}

/** `scrum board take|release <ref>`: writes the member's start of an item, or gives it back, by the rule that dispatch and `ticket start` follow. Returns the text to print. */
export function takeCommand(p: Paths, config: Config, ports: Ports, positional: readonly string[], flags: Flags, now: Date): string {
  const member = memberOf(flags)
  if (member === null) return 'say who you are: run it in a session started under a member name (SCRUM_NAME), or pass --as <member>'
  const text = positional[1] ?? ''
  // The same number is in each repository of the team, so a bare one names none of them: it is not read as the default repository's.
  if (/^\d+$/.test(text) && config.repos.length > 1) return `pass the repository with the number: <repo>#<number>, where the repository is one of: ${config.repos.map(shortRepo).join(', ')}`
  const ref = parseRef(text, config)
  if (ref === null) return 'pass an issue as <number> or <repo>#<number>'
  const snapshot = loadSnapshot(p)
  if (snapshot === null) return `the board has not been read yet; run ${SCRUM_CLI} refresh`
  const isTake = positional[0] === 'take'
  const wanted = `${ref.repo}#${ref.number}`
  const notThere = `${wanted} is not in this team's part of the board copy (run ${SCRUM_CLI} refresh if it was added just now)`
  let board = snapshot
  let item = board.items.find((one) => one.repo === ref.repo && one.number === ref.number)
  if (item === undefined && isTake) {
    // An open issue of the team's repositories that is on no board yet is added, and its row put into the copy; one that is on the board already is not touched.
    const added = addedRow(config, ports, ref)
    if (typeof added === 'string') return added
    if (added !== null) {
      board = { ...snapshot, items: [...snapshot.items, added] }
      saveSnapshot(p, board)
      item = added
    }
  }
  if (item === undefined) return notThere
  try {
    const run = isTake && flags['status-only'] === true ? moveToDoingAlone : isTake ? takeItem : releaseItem
    const problem = run({ p, config, writer: ports.writer, board: ports.board, now, assigneeNow: (one) => assigneeOnBoard(ports, one, now) }, board, item, member)
    if (problem !== null) return `not ${isTake ? 'taken' : 'released'}: ${problem}`
  } catch (error) {
    return `could not write ${label(item)}: ${(error instanceof Error ? error.message : String(error)).slice(0, 400)}`
  }
  if (isTake && flags['status-only'] === true) return `${label(item)}: ${config.statuses.doing}, assignee left as it is`
  return isTake ? `${label(item)}: In Progress, assigned to ${member}` : `${label(item)}: given back (${config.statuses.next}, no assignee)`
}
