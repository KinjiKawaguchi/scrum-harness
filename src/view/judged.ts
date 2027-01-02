/** The judgement before a tool call over a copy: what it reads of the harness's state comes from the copy, and nothing of the state folder. */
import type { Judged } from '../hooks/handlers.ts'
import type { JudgementCopy } from './read.ts'

export const judgedFrom = (copy: JudgementCopy): Judged => ({
  board: () => copy.board,
  ticketSessions: () => copy.ticketSessions,
  isKeptOut: () => copy.isKeptOut,
})
