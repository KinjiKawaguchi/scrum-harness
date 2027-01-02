/**
 * Everything the judgement before a tool call takes from the copy, from one call. Either all of it is taken or none is: a judgement made with a part missing would
 * answer as if the team had no such part.
 */
import { join } from 'node:path'
import type { Snapshot } from '../board/types.ts'
import { FIELD_LISTS } from './fields.ts'
import { readViewFile, VIEW_FILES, type FolderCheck, type ViewName } from './files.ts'
import type { Settings } from './write.ts'

export type JudgementCopy = Settings & {
  /** null when there is no board copy */
  readonly board: Snapshot | null
  /** When the settings were written, as the writer said */
  readonly writtenAt: string
}

export type CopyRead = { readonly copy: JudgementCopy } | { readonly problem: string }

type Fields_ = Readonly<Record<string, unknown>>

const isRecord = (value: unknown): value is Fields_ => typeof value === 'object' && value !== null && !Array.isArray(value)
const isTexts = (value: unknown): boolean => Array.isArray(value) && value.every((one) => typeof one === 'string')

const SHAPES: Readonly<Record<ViewName, (value: Fields_) => boolean>> = {
  settings: ({ writtenAt, config, isKeptOut, ticketSessions, fundingDirs }) =>
    typeof writtenAt === 'string' &&
    isRecord(config) && typeof config.techlead === 'string' && isTexts(config.members) &&
    typeof isKeptOut === 'boolean' &&
    Array.isArray(ticketSessions) && ticketSessions.every((one) => isRecord(one) && typeof one.name === 'string') &&
    isRecord(fundingDirs) && isTexts(fundingDirs.claude) && isTexts(fundingDirs.codex),
  board: ({ board }) => board === null || (isRecord(board) && Array.isArray(board.items)),
}

function readPart(dir: string, name: ViewName, owner: number, folderProblem: FolderCheck): { readonly part: Fields_ } | { readonly problem: string } {
  const read = readViewFile(dir, name, owner, folderProblem)
  if ('problem' in read) return read
  const path = join(dir, VIEW_FILES[name].file)
  const { value } = read
  if (isRecord(value) && value.fields !== FIELD_LISTS) return { problem: `${path} was written for another list of fields than this harness reads` }
  return isRecord(value) && SHAPES[name](value) ? { part: value } : { problem: `${path} does not hold what it is to hold` }
}

/** `owner` is the user id of the account that owns the harness's state. */
export function readCopy(dir: string, owner: number, folderProblem: FolderCheck): CopyRead {
  const settings = readPart(dir, 'settings', owner, folderProblem)
  if ('problem' in settings) return settings
  const board = readPart(dir, 'board', owner, folderProblem)
  if ('problem' in board) return board
  const { writtenAt, config, isKeptOut, ticketSessions, fundingDirs } = settings.part as unknown as JudgementCopy
  return { copy: { writtenAt, config, isKeptOut, ticketSessions, fundingDirs, board: board.part.board as Snapshot | null } }
}
