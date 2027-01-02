/**
 * How the account that owns the harness's state puts the copy down. Only the listed fields go into it, whatever is given. The file of the settings carries when it
 * was written, so that a copy that is no longer kept up can be told, and is therefore written each time.
 */
import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import type { FundingDirs } from '../members/funding-dirs.ts'
import type { TicketSession } from '../tickets/sessions.ts'
import { FIELD_LISTS, judgementBoard, judgementConfig, judgementSessions } from './fields.ts'
import { writeViewFile } from './files.ts'

export type Settings = {
  readonly config: Config
  /** Whether the team keeps its agents from the harness's own commands and files, which also depends on what the board can be told (`keepsAgentsOut`) */
  readonly isKeptOut: boolean
  readonly ticketSessions: readonly TicketSession[]
  readonly fundingDirs: FundingDirs
}

export function writeSettingsCopy(dir: string, { config, isKeptOut, ticketSessions, fundingDirs }: Settings, now: Date, isStillOurs?: () => boolean): ReturnType<typeof writeViewFile> {
  const value = { fields: FIELD_LISTS, writtenAt: now.toISOString(), config: judgementConfig(config), isKeptOut, ticketSessions: judgementSessions(ticketSessions), fundingDirs }
  return writeViewFile(dir, 'settings', value, isStillOurs)
}

/** `null`: the harness holds no board. */
export function writeBoardCopy(dir: string, board: Snapshot | null, isStillOurs?: () => boolean): ReturnType<typeof writeViewFile> {
  return writeViewFile(dir, 'board', { fields: FIELD_LISTS, board: board === null ? null : judgementBoard(board) }, isStillOurs)
}
