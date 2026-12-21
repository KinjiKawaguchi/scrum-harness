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
import { githubReaderGate } from './reader-gate.ts'
import { githubTicketSource } from './tickets.ts'

/**
 * The name the GraphQL ledger records a call under: the team's value on the board, else the team's unit in the org. A team that sets neither (an Epic team has no board
 * value) would otherwise be told apart from none by nothing, and the ledger could not say which team spends what.
 */
export const ledgerTeamOf = (config: Config): string => config.team?.value ?? orgUnitOf(config) ?? ''

/** Handles the GitHub Project board, issues, and PRs with gh and the configured scripts. */
export function githubPorts(config: Config): Pick<Ports, 'board' | 'writer' | 'actions' | 'issues' | 'code' | 'notices' | 'ticketMaker' | 'tickets' | 'ticketTree' | 'mainChecks' | 'readerGate'> {
  const { run, within } = ghFor(config.host, (raw) => limitGuard({ directory: sharedDir(), team: ledgerTeamOf(config), raw }))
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
  }
}
