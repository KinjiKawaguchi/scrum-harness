import type { Config } from '../../config.ts'
import type { Ports } from '../../ports/index.ts'
import { bashActionReader } from './action-reader.ts'
import { githubBoardWriter, realExec } from './board-writer.ts'
import { githubCodeHost } from './code-host.ts'
import { githubNoticeSource } from './notice-source.ts'
import { orgUnitOf } from '../../members/org-check.ts'
import { sharedDir } from '../../board/shared.ts'
import { ghFor } from './gh.ts'
import { limitGuard } from './limit-guard.ts'
import { githubIssueThread } from './issues.ts'
import { projectBoardSource } from './project-board.ts'
import { githubTicketMaker } from './ticket-maker.ts'
import { githubTicketTree } from './ticket-tree.ts'
import { githubMainChecks } from './main-checks.ts'
import { githubPassCheck } from './pass-check.ts'
import { githubPassPoster } from './pass-post.ts'
import { githubReaderGate } from './reader-gate.ts'
import { githubTicketSource } from './tickets.ts'

/**
 * The two names the GraphQL ledger records a call under. `team` is the team's value on the board (the lint of the board's team options reads it, so a unit must never be
 * written there); `unit` is the team's unit in the org, which the report uses to tell a team with no board value (an Epic team) from the others.
 */
export const ledgerNamesOf = (config: Config): { readonly team: string; readonly unit: string } => ({ team: config.team?.value ?? '', unit: orgUnitOf(config) ?? '' })

/** Handles the GitHub Project board, issues, and PRs with gh and the configured scripts. */
export function githubPorts(config: Config): Pick<Ports, 'board' | 'writer' | 'actions' | 'issues' | 'code' | 'notices' | 'ticketMaker' | 'tickets' | 'ticketTree' | 'mainChecks' | 'readerGate' | 'passPoster' | 'passCheck'> {
  const { run, within } = ghFor(config.host, (raw) => limitGuard({ directory: sharedDir(), ...ledgerNamesOf(config), raw }))
  return {
    board: projectBoardSource(run, config),
    writer: githubBoardWriter(config, realExec(config), run),
    actions: bashActionReader(config),
    issues: githubIssueThread(run),
    code: githubCodeHost(run, config, within),
    notices: config.mergeNotice === undefined ? null : githubNoticeSource(run),
    ticketMaker: githubTicketMaker(config, run),
    tickets: githubTicketSource(run),
    ticketTree: githubTicketTree(run),
    mainChecks: githubMainChecks(run),
    readerGate: githubReaderGate(run),
    passPoster: githubPassPoster(run),
    passCheck: githubPassCheck(run),
  }
}
