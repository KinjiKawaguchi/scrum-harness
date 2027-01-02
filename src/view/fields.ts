/**
 * What the judgement before a tool call reads of the configuration, the board and the ticket sessions, which is all that a copy for another account holds. A section
 * is named with the fields read in it, and `true` takes a value whole. A section that is there stays there, also with none of its fields: that it is there is read
 * too.
 */
import { createHash } from 'node:crypto'
import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import type { TicketSession } from '../tickets/sessions.ts'

export type Fields = true | { readonly [name: string]: Fields }

/** The name that stands for every entry of a map or of a list. */
export const EVERY_ENTRY = '*'

export const JUDGEMENT_FIELDS: Fields = {
  techlead: true,
  members: true,
  guardedNames: true,
  defaultRepo: true,
  statuses: true,
  wipLimit: true,
  reasonNone: true,
  scripts: true,
  // Read where the ports of the judgement are built: the folders of the session records and of the funding sources.
  claudeConfigDirs: true,
  alerts: { enabled: true, liaison: true },
  sprint: { pointsField: true, pointBudgets: true },
  runtime: { talk: { enabled: true } },
  mergeNotice: { keyDirs: true },
  launch: {
    ticket: { handoffLabel: true, agent: true, machines: { [EVERY_ENTRY]: { keys: { dir: true } } } },
    // `timeline` is read by no judgement: the hooks of a session's timeline go by it (timeline/).
    mcp: { command: true, org: true, team: true, timeline: true },
    funding: {},
  },
}

/** Of the board: what the In Progress limit, the label of an item and the gate on story points read. No title, author or reason. */
export const BOARD_FIELDS: Fields = {
  items: { [EVERY_ENTRY]: { kind: true, repo: true, number: true, ref: true, state: true, status: true, points: true, subIssues: true, epic: true } },
}

/** Of the ticket sessions: which session a hook runs in, its ticket, and its worktree, whose project settings it may not write. */
export const SESSION_FIELDS: Fields = { [EVERY_ENTRY]: { name: true, ticket: { repo: true, number: true }, repo: true, worktree: true } }

/** The number of the copy's form: raised when a field keeps its name and what it holds comes to mean something else. */
export const VIEW_FORMAT = 1

/** Names the form and the three lists. A copy written for others may lack a field that this harness reads, so it is not read. */
export const FIELD_LISTS = createHash('sha256').update(JSON.stringify([VIEW_FORMAT, JUDGEMENT_FIELDS, BOARD_FIELDS, SESSION_FIELDS])).digest('hex')

/** The entry of `fields` for a name, by the name or by the one that stands for every name. */
export function fieldsOf(fields: Fields, name: string): Fields | undefined {
  if (fields === true) return true
  if (Object.hasOwn(fields, name)) return fields[name]
  return Object.hasOwn(fields, EVERY_ENTRY) ? fields[EVERY_ENTRY] : undefined
}

function picked(value: unknown, fields: Fields): unknown {
  if (fields === true || typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) {
    const each = fieldsOf(fields, EVERY_ENTRY)
    return each === undefined ? [] : value.map((one) => picked(one, each))
  }
  const entries = Object.entries(value).flatMap(([name, one]) => {
    const wanted = fieldsOf(fields, name)
    return wanted === undefined || one === undefined ? [] : [[name, picked(one, wanted)] as const]
  })
  return Object.fromEntries(entries)
}

/** The configuration with the fields of `JUDGEMENT_FIELDS` alone. It is a `Config` to the judgement only: what else reads a configuration is not given this one. */
export const judgementConfig = (config: Config): Config => picked(config, JUDGEMENT_FIELDS) as Config

/** The board and the sessions likewise, with the fields of `BOARD_FIELDS` and `SESSION_FIELDS` alone. */
export const judgementBoard = (board: Snapshot): Snapshot => picked(board, BOARD_FIELDS) as Snapshot
export const judgementSessions = (sessions: readonly TicketSession[]): readonly TicketSession[] => picked(sessions, SESSION_FIELDS) as readonly TicketSession[]
