import { statSync } from 'node:fs'
import { lintBoard } from '../board/rules.ts'
import { lintDoingUntouched } from '../board/untouched.ts'
import { readStateMarks, type StateMark } from '../team/state-log.ts'
import { lintDecisionsWithoutRequest } from '../board/judge-requests.ts'
import { loadSnapshot } from '../board/snapshot.ts'
import type { Snapshot } from '../board/types.ts'
import { configPath, dispatchOf, teamNamesOf, type Config } from '../config.ts'
import type { HookFile, SessionDirectory, WatchHookTimeout } from '../ports/index.ts'
import { logError, readJson, readTeamUid, type Paths } from '../store.ts'
import { readHeartbeats, recordSessionStates } from '../team/heartbeat.ts'
import { lintReadyWaits } from '../team/ready.ts'
import { ticketScope, workScope } from '../tickets/scope.ts'
import { lintStaffing, type ReadySince } from '../team/staffing.ts'
import { lintBlockedByUnread, type BlockedByUnread } from '../board/blocked-by-read.ts'
import { lintNoticeAccount, readNoticeAccount, type NoticeAccount } from '../notices/account.ts'
import { lintLeadAbove } from '../team/lead-wait.ts'
import { lintTeam } from '../team/rules.ts'
import { readFundingDirs } from '../members/funding-dirs.ts'
import { expandHome } from '../paths.ts'
import { placementOf } from '../tickets/machines.ts'
import { readRemoteReports, remoteNotes } from '../tickets/remote-report.ts'
import { DEFAULT_REMOTE_REPORT_MINUTES } from '../tickets/config.ts'
import { lintAuthRefusals, readAuthRefusals, type AuthRefusal } from '../team/auth-refusal.ts'
import { userSessionsOf } from '../team/drop-notes.ts'
import { lintShellWaits, readShellRuns, type ShellRunFile } from '../team/shell-wait.ts'
import { aggregateMembers } from '../team/state.ts'
import type { MemberState, SessionSignal } from '../team/types.ts'
import { EMPTY_HISTORY, loadCountingHistory, type CountingHistory } from '../sprint/counting-history.ts'
import { busyMinutesOf } from '../sprint/busy.ts'
import { lintSprint } from '../sprint/rules.ts'
import { evaluateAlerts } from '../alerts/rules.ts'
import { readAlertState } from '../alerts/state.ts'
import { EMPTY_ALERT_STATE, type AlertState } from '../alerts/types.ts'
import { readDispatches } from '../dispatch/records.ts'
import { readSeen, type SeenMap } from '../dispatch/progress.ts'
import { lintDispatch } from '../dispatch/rules.ts'
import type { DispatchRecord } from '../dispatch/types.ts'
import { currentRuleName } from '../compat.ts'
import { isValidIdleAck } from '../dispatch/idle-ack.ts'
import { latestAnswers } from '../requests/answered.ts'
import { lintRequests } from '../requests/rules.ts'
import { findTurnErrors, lintTurnErrors, type MemberTurnError } from '../members/api-errors.ts'
import { currentBudget, readBudgetRecord } from '../budget/record.ts'
import { lintBudget } from '../budget/rules.ts'
import type { BudgetStatus } from '../ports/index.ts'
import { readMemberSources, type MemberSource } from '../members/funding.ts'
import { lintGraphqlAllowance, lintGraphqlUse } from '../board/allowance.ts'
import { readUse, summarizeUse, type UseSummary } from '../board/graphql-use.ts'
import { isLeadSeen, routeToTeams } from '../board/finding-teams.ts'
import { addressTickets } from '../tickets/addressee.ts'
import { lintEpicTeams } from '../board/epic-teams.ts'
import { lintScopes } from '../board/scope-lint.ts'
import { readScopes, type ScopesRead } from '../board/scopes.ts'
import { readWholeCopyOf, sharedDir } from '../board/shared.ts'
import { readCostRecord, type CostRecord } from '../board/shared.ts'
import { readContinued, type Continued } from '../members/continued.ts'
import { readOver, type OverRecord } from '../members/over-threshold.ts'
import { lintContinued, lintOverThreshold, lintRefusedStarts, lintStartFailures } from '../members/rules.ts'
import { lintView, viewHealth, type ViewHealth } from '../view/health.ts'
import { activeFreeze, readFreeze, type Freeze } from '../freeze/freeze.ts'
import { leftOutOfCount, lintStandbyBusy, readStandby, viewStandby, type Standby } from '../members/standby.ts'
import { readStartFailures, type StartFailure } from '../members/start-failures.ts'
import { lintLaunchConfig } from '../members/launch-check.ts'
import { lintFreshness, lintTeamValue, lintTeamValues } from '../board/freshness.ts'
import { readRefreshFailure, type RefreshFailure } from '../board/refresh-failure.ts'
import { lintNodeProof } from '../agency-runtime/node-proof-check.ts'
import { lintTaken } from '../agency-runtime/task-taken-check.ts'
import { allTaken, takenDirOf, type TakenNotice } from '../notices/task-taken.ts'
import { lintRuntimeUnread } from '../agency-runtime/unread-check.ts'
import { lintChildNeedsMembers, readNeedsBelow, type KeptNeedsBelow } from '../agency-runtime/needs-members.ts'
import type { UnsignedRecord } from '../agency-runtime/node-proof.ts'
import { lintUserClipboard } from '../members/clipboard-check.ts'
import { lintTalkWithoutMcp } from '../members/mcp-check.ts'
import { lintOrgOperations } from '../members/org-operations.ts'
import { lintOrg, lintUnitSplit, orgUnitOf, readOrg, type OrgReading } from '../members/org-check.ts'
import { readGrantFile, type MadeKey } from '../tickets/grant-file.ts'
import { readMainRecord, type MainRecord } from '../mainwatch/record.ts'
import { readReaderRecord, type ReaderRecord } from '../readergate/record.ts'
import { lintReaderWaits } from '../readergate/rules.ts'
import { lintMergeOrder, lintMergeStuck } from '../readergate/stuck.ts'
import { lintOrphanGrants, lintWorkerKeys, readGrantRecord, type GrantRecord } from '../tickets/grants.ts'
import { lintLeadTold, type LeadToldRecord } from '../otherteams/tell.ts'
import { lintTicketLeadsTold, readTicketTold, type TicketToldRecord } from '../otherteams/ticket-leads.ts'
import { readOtherTeams } from '../otherteams/read.ts'
import { epicTeamNames } from '../tickets/epics.ts'
import { epicUnitOf } from '../tickets/epic-unit.ts'
import { lintTicketTeams } from '../tickets/ticket-teams.ts'
import { lintOrgLead } from '../members/org-lead.ts'
import { lintRemovedAgents } from '../requests/removed-agents.ts'
import { readBackgrounds, withBackgroundWork } from '../members/background.ts'
import { lintStuck, readStuck, type Stuck } from '../members/stuck.ts'
import { lintGuardHooks } from '../members/guard-hooks.ts'
import { lintWatchHook } from '../members/watch-hook.ts'
import { readOrgRequests } from '../requests/org-requests.ts'
import { readRequests } from '../requests/store.ts'
import type { OwnerRequest } from '../requests/types.ts'
import { missingImportFolders } from '../tickets/import-trust.ts'
import { readCapacity, type Capacity } from '../tickets/capacity.ts'
import { lintNoSession } from '../team/no-session.ts'
import { readOrphans, type Orphans } from '../tickets/orphans.ts'
import { lintTicketEpicShared } from '../tickets/epic-sharing.ts'
import { heldByOtherTeams } from '../tickets/held.ts'
import { readTicketsElsewhere } from '../agency-runtime/tickets-elsewhere.ts'
import { claimedLeftOut, claimsOf, CUT_NOTE, lintHeldElsewhere, type Elsewhere } from '../board/held-elsewhere.ts'
import { lintTicketIdle } from '../tickets/idle.ts'
import { itemsHeldBySession, lintImportFolders, lintTicketDead, lintTicketOrphans, lintTicketPrompt, lintTicketState, lintTicketWorktrees } from '../tickets/rules.ts'
import { lintTicketRepoUnknown } from '../tickets/repo-names.ts'
import { readTicketSessions, type TicketSession } from '../tickets/sessions.ts'
import { UNANSWERED_KEEP_MINUTES, type UnansweredMessage } from '../alerts/owner-unanswered.ts'
import { readUnansweredMessages } from '../talk/store.ts'
import { lintTalkUnclaimed, readWaitingMessages, type WaitingMessage } from '../talk/unclaimed.ts'
import { lintTalkDefinition, readDefinitionRefusal, type DefinitionRefusal } from '../talk/definition-refusal.ts'
import { applyAcks, type Ack } from './acks.ts'
import { bySeverity, makeFinding, type Finding } from './types.ts'

export type LintContext = {
  readonly snapshot: Snapshot | null
  /** Activity of the TechLead and the members */
  readonly members: readonly MemberState[]
  readonly acks: readonly Ack[]
  readonly config: Config
  readonly now: Date
  /** Past records used when counting effort (the checkpoint records and the time when all sessions were stalled). If absent, no checkpoint is excluded */
  readonly history?: CountingHistory
  /** The minutes each In Progress or Next item's ticket session was busy, by label (`busyMinutesByLabel`); the sprint findings say it beside the count of checkpoints */
  readonly busyMinutes?: ReadonlyMap<string, number>
  /** The record of work handed to free members */
  readonly dispatches?: readonly DispatchRecord[]
  /** The time first seen, remembered by stall detection */
  readonly alerts?: AlertState
  /** The work markers the watch process last saw, per member and per issue (so that A-NUDGE-IGNORED compares with the same marker as the nudge decision) */
  readonly seen?: SeenMap
  /** Requests to the owner. One the owner answered and the team has not closed becomes R-ANSWERED. */
  readonly requests?: readonly OwnerRequest[]
  /** The requests of every team of the org, this team's included: a request another team filed still brings an item to the owner's inbox (B-JUDGE-NO-REQUEST). Without it, this team's requests. */
  readonly orgRequests?: readonly OwnerRequest[]
  /** Members that were started and showed no sign of life (M-START-FAILED) */
  readonly startFailures?: readonly StartFailure[]
  /** Whether the copy the sessions are judged from is kept up, for a team that has one (M-VIEW) */
  readonly view?: ViewHealth | null
  /** What the last refresh cost in GraphQL points */
  readonly graphqlCost?: CostRecord | null
  /** What the harness itself spent of the hour's GraphQL points, from its own calls */
  readonly graphqlUse?: UseSummary
  /** What the harness of this machine counted of its own in the hour that ends at a reset time (for B-GRAPHQL-LOW) */
  readonly graphqlCounted?: (resetAt: string) => number
  /** The members the lead keeps idle on purpose */
  readonly standby?: readonly Standby[]
  /** The lead's stop on new work for the whole team */
  readonly freeze?: Freeze | null
  /** The members left on a source past its threshold */
  readonly overThreshold?: readonly OverRecord[]
  /** The Codex members that were told to go on, by name */
  readonly continued?: Continued
  /** The account each member started on, or why its start was refused (M-SOURCE-REFUSED) */
  readonly memberSources?: readonly MemberSource[]
  /** The sessions made for tickets (M-TICKET-WORKTREE) */
  readonly ticketSessions?: readonly TicketSession[]
  /** The notices of tasks taken from agents (M-TASK-TAKEN-UNREAD) */
  readonly takenNotices?: readonly TakenNotice[]
  /** The sessions made for tickets by the other teams of this machine (the folders next to the state directory), read only when an issue is In Progress: the team that runs one says its item's state (M-TICKET-STATE), the others do not */
  readonly otherTeamsTicketSessions?: readonly TicketSession[]
  /** The items (`repo#number`) that the fresh reports of other machines say a ticket session works on, for this team and the other teams of this machine (read when an issue is In Progress) */
  readonly remoteHeld?: readonly string[]
  /** What the node says live agents of the org's other teams hold (`ticketsElsewhere`), by item; null when it handed none that counts */
  readonly ticketsElsewhere?: Elsewhere | null
  /** The team's state directory (the folders next to it hold the other teams of the machine) */
  readonly stateDir?: string
  /** The high and medium findings of the other teams on this machine that this team's lead reads (`otherTeams`), each named with its team */
  readonly otherTeams?: readonly Finding[]
  /** What came of telling the lead above of this team's findings (`otherTeams.tell`) */
  readonly leadTold?: LeadToldRecord | null
  /** What the last telling of the leads of the teams the tickets are for could not do (`cache/ticket-told.json`); null when there is none */
  readonly ticketTold?: TicketToldRecord | null
  /** The kind of account the configured merge-notice account is, from the latest comment of it that was read */
  readonly noticeAccount?: NoticeAccount | null
  /** What the teams of the machine say of their scopes on the board; null when the teams do not share a folder */
  readonly scopes?: ScopesRead | null
  /** The whole board as the teams of the machine last read it, for a team whose `snapshot` is narrowed to its own part; null when there is no shared copy */
  readonly wholeBoard?: Pick<Snapshot, 'items'> | null
  /** Whether a session of a team's lead was seen lately in that team's state directory (the lead is running); absent, no lead is taken as running */
  readonly isLeadSeen?: (stateDir: string, lead: string) => boolean
  /** The state changes of every session of the team (the state log), for the time since a member was last busy */
  readonly stateMarks?: readonly StateMark[]
  /** The items In Progress that no ticket session works on (M-TICKET-ORPHAN) */
  readonly ticketOrphans?: Orphans
  /** The sessions whose login was refused and have not worked since (M-AUTH-REFUSED) */
  readonly authRefusals?: readonly AuthRefusal[]
  /** The login directories the node knows (its funding sources'), which a finding may name: any other login came from a note */
  readonly knownLogins?: ReadonlySet<string>
  /** The shell commands the sessions of the team are still waiting for (M-SHELL-WAIT) */
  readonly shellRuns?: readonly ShellRunFile[]
  /** What the last refresh of the dispatching machine found of its capacity (M-TICKET-STALLED, through the alerts) */
  readonly ticketCapacity?: Capacity | null
  /** The team's weekly budget as the node last said, when it is fresh (B-BUDGET-OVER, B-BUDGET-WARNING) */
  readonly budget?: BudgetStatus | null
  /** Members whose last reply was an API error (M-API-ERROR) */
  readonly turnErrors?: readonly MemberTurnError[]
  /** What the settings files of this team's Claude Code directories say of the `scrum watch` hook (M-WATCH-HOOK-SHORT) */
  readonly watchHooks?: readonly WatchHookTimeout[]
  /** What those files say of the harness's hooks as a whole (M-GUARD-GONE and the rules beside it) */
  readonly hookFiles?: readonly HookFile[]
  /** Members whose window shows that they are stuck (M-STUCK) */
  readonly stuck?: Stuck
  /** Why the last refresh of the board failed, until one works (B-SNAPSHOT-STALE, B-TEAM-VALUE) */
  readonly refreshFailure?: RefreshFailure | null
  /** The team values the teams of this machine have used the board with in the last two hours (B-TEAM-VALUE-UNKNOWN) */
  readonly teamsInUse?: readonly string[]
  /** What the harness read of the org definition, to compare the team's members with it (M-ORG-MEMBER-MISSING, M-ORG-AGENT-UNRUN, M-ORG-UNIT-MISSING, M-ORG-UNREAD) and the requests held for an agent it does not have (R-AGENT-REMOVED). If absent, nothing is compared */
  readonly org?: OrgReading
  /** The keys granted to agents on the node, as it last listed them (M-WORKER-KEY-EXPIRES) */
  readonly grants?: GrantRecord | null
  readonly mainChecks?: MainRecord | null
  /** The pull requests that wait for the reader's PASS, as the last refresh found them (M-READER-WAITS) */
  readonly readerGate?: ReaderRecord | null
  /** The keys `epic-team create` made for this team, with the machine of each (the file beside the state directory) */
  readonly madeKeys?: readonly MadeKey[]
  /** The names of the Epic teams whose state directory is there, for M-WORKER-KEY-ORPHAN */
  readonly epicTeams?: readonly string[] | null
  /** The owner's messages that wait to be handed to a session (M-TALK-UNCLAIMED) */
  readonly talkWaiting?: readonly WaitingMessage[]
  /** The owner's messages that no agent has answered yet (M-OWNER-UNANSWERED) */
  readonly talkUnanswered?: readonly UnansweredMessage[]
  /** The org definition version the node holds that the harness could not verify (M-TALK-DEFINITION) */
  readonly talkDefinitionRefusal?: DefinitionRefusal | null
  /** The folders of `launch.ticket.trustedImports` that are not on this machine (M-TICKET-IMPORT-FOLDER) */
  readonly missingImportFolders?: readonly string[]
  /** Whether the tmux server passes what a program writes to its terminal on to the clipboard (M-USER-CLIPBOARD); only the lint command asks it */
  readonly isClipboardOpen?: boolean
  /** The calls that change work taken without a proof of the node while the mode is `warn` (M-NODE-PROOF-UNSIGNED) */
  readonly nodeProofUnsigned?: UnsignedRecord | null
  /** When each ready issue that waits unassigned was first seen ready (T-NEEDS-MEMBERS) */
  readonly readySince?: ReadySince
  /** The teams below this team's unit that the node last said need members (T-CHILD-NEEDS-MEMBERS) */
  readonly needsBelow?: KeptNeedsBelow | null
  /** What the last refresh left unread of the blockers of open issues (B-BLOCKED-BY-UNREAD) */
  readonly blockedByUnread?: BlockedByUnread | null
}

export type LintResult = { readonly active: readonly Finding[]; readonly acked: readonly Finding[] }

const EMPTY: Snapshot = { fetchedAt: new Date(0).toISOString(), items: [], openIssues: [] }

export function lintAll(ctx: LintContext): LintResult {
  const snapshot = ctx.snapshot ?? EMPTY
  const subordinates = ctx.members.filter((member) => ctx.config.members.includes(member.name))
  // A member the lead keeps idle on purpose is no T-IDLE, and its busy time without an item is reported as a stale mark.
  const onStandby = viewStandby(ctx.standby ?? [], ctx.snapshot, ctx.config, ctx.now, latestAnswers(ctx.requests ?? []), ctx.requests ?? []).active
  // What a member's standby waits for is handed other work meanwhile (when the dispatch runs), so it is neither a second item of theirs nor a silence the lead must break.
  const waitedItems = leftOutOfCount(onStandby, ctx.snapshot, ctx.config, ctx.now, ctx.requests ?? [])
  const handedWork = dispatchOf(ctx.config).enabled ? new Set(onStandby.filter((one) => one.waitsFor !== undefined).map((one) => one.name)) : new Set<string>()
  const standbyNames = new Set(onStandby.map((one) => one.name))
  // What other teams say their agents hold leaves an item with no assignee out of B-DOING-NO-ASSIGNEE; the unlisted ones carry a note when the list may be a part.
  const sessionHeld = new Set([...itemsHeldBySession([...(ctx.ticketSessions ?? []), ...(ctx.otherTeamsTicketSessions ?? [])], snapshot), ...(ctx.remoteHeld ?? []), ...waitedItems])
  const claimed = claimedLeftOut(snapshot, ctx.config, ctx.ticketsElsewhere ?? null, sessionHeld)
  const withCutNote = (finding: Finding): Finding => (ctx.ticketsElsewhere?.isPartial === true && finding.rule === 'B-DOING-NO-ASSIGNEE' ? { ...finding, message: `${finding.message}${CUT_NOTE}` } : finding)
  // Read from the board itself, so the team an item is for raises the same finding: a team that reads the whole board leaves those of teams that have a lead on this machine to that lead.
  // What rests on this team's own records or settings (its members' untouched items, hand-overs, ticket sessions, the reader gate, alerts, the sprint) is raised by no other team, and stays here.
  const ofItems = routeToTeams([
    ...lintBoard(snapshot, ctx.config, ctx.now, sessionHeld).filter((finding) => !(finding.rule === 'B-DOING-NO-ASSIGNEE' && claimed.has(finding.subject))).map(withCutNote),
    ...lintHeldElsewhere(snapshot, ctx.config, ctx.ticketsElsewhere ?? null, sessionHeld),
    ...lintDecisionsWithoutRequest(snapshot, ctx.orgRequests ?? ctx.requests ?? [], ctx.config),
  ], ctx.snapshot ?? null, ctx.scopes ?? null, ctx.stateDir ?? '', ctx.now, ctx.isLeadSeen ?? (() => false))
  const unaddressed = [
    ...ofItems,
    ...lintDoingUntouched(ctx.snapshot, ctx.stateMarks ?? [], ctx.config, ctx.now, new Set([...itemsHeldBySession([...(ctx.ticketSessions ?? []), ...(ctx.otherTeamsTicketSessions ?? [])], snapshot), ...(ctx.remoteHeld ?? [])])),
    ...lintFreshness(ctx.snapshot, ctx.refreshFailure ?? null, ctx.config, ctx.now),
    ...lintTeamValue(ctx.refreshFailure ?? null),
    ...lintTeamValues(ctx.snapshot ?? null, ctx.teamsInUse ?? [], ctx.config, ctx.now),
    ...lintTeam(subordinates, snapshot, ctx.config, ctx.now),
    ...lintNoSession(ctx.members, ctx.stateMarks ?? [], ctx.config, ctx.now),
    ...lintAuthRefusals(ctx.authRefusals ?? [], ctx.now, ctx.knownLogins ?? null),
    ...lintShellWaits(ctx.shellRuns ?? [], ctx.now),
    ...lintLeadAbove(ctx.members, ctx.config, ctx.now),
    ...lintNoticeAccount(ctx.noticeAccount ?? null, ctx.config),
    ...lintScopes(ctx.scopes ?? null, ctx.stateDir ?? '', ctx.now),
    ...lintEpicTeams((ctx.wholeBoard ?? ctx.snapshot)?.items ?? null, ctx.config, ctx.org ?? null, ctx.scopes ?? null, epicUnitOf(ctx.config, ctx.org ?? null)),
    ...lintTicketTeams((ctx.wholeBoard ?? ctx.snapshot)?.items ?? null, ctx.config, epicUnitOf(ctx.config, ctx.org ?? null)),
    ...lintReaderWaits(ctx.readerGate ?? null, ctx.config, ctx.now),
    ...lintMergeStuck(ctx.readerGate ?? null, ctx.config, ctx.now, ctx.mainChecks),
    ...lintMergeOrder(ctx.readerGate ?? null, ctx.config),
    ...lintSprint(snapshot, ctx.history ?? EMPTY_HISTORY, ctx.config, ctx.now, ctx.busyMinutes),
    ...lintDispatch(ctx.dispatches ?? [], ctx.config, ctx.now, subordinates, ctx.snapshot, ctx.seen ?? {}),
    ...evaluateAlerts({ ...ctx, dispatches: ctx.dispatches ?? [], alerts: ctx.alerts ?? EMPTY_ALERT_STATE }).findings,
    ...lintRequests(ctx.requests ?? [], ctx.config),
    ...lintStartFailures(ctx.startFailures ?? [], ctx.members),
    ...lintView(ctx.view ?? null, ctx.now),
    ...lintRefusedStarts(ctx.memberSources ?? [], ctx.members),
    ...lintTicketWorktrees(ctx.ticketSessions ?? []),
    ...lintTaken(ctx.takenNotices ?? [], ctx.ticketSessions ?? [], ctx.now),
    ...(ctx.stateDir === undefined ? [] : lintTicketEpicShared(ctx.stateDir, ctx.config.launch?.ticket)),
    ...lintTicketDead(ctx.ticketSessions ?? []),
    ...lintTicketRepoUnknown(ctx.ticketSessions ?? [], ctx.config),
    ...lintTicketPrompt(ctx.ticketSessions ?? []),
    ...lintTicketState(ctx.ticketSessions ?? [], ctx.snapshot, ctx.config),
    ...lintTicketIdle(ctx.ticketSessions ?? [], ctx.wholeBoard ?? ctx.snapshot ?? null, ctx.config, ctx.now),
    ...lintTicketOrphans(ctx.ticketOrphans ?? {}, ctx.now),
    ...lintImportFolders(ctx.missingImportFolders ?? []),
    ...lintTalkUnclaimed(ctx.talkWaiting ?? [], ctx.now),
    ...lintTalkDefinition(ctx.talkDefinitionRefusal ?? null, ctx.now),
    ...lintContinued(ctx.continued ?? {}, ctx.now),
    ...lintGraphqlAllowance(ctx.graphqlCost ?? null, ctx.now, ctx.graphqlCounted),
    ...(ctx.graphqlUse === undefined ? [] : lintGraphqlUse(ctx.graphqlUse, ctx.graphqlCost?.cost?.limit ?? null)),
    ...lintStandbyBusy(onStandby, subordinates, ctx.config, ctx.now),
    ...lintOverThreshold(ctx.overThreshold ?? [], ctx.now),
    ...lintBudget(ctx.budget ?? null),
    ...lintTurnErrors(ctx.turnErrors ?? []),
    ...lintStuck(ctx.stuck ?? {}, ctx.now),
    ...lintWatchHook(ctx.watchHooks ?? [], ctx.config),
    ...lintGuardHooks({ ...ctx, otherHooks: ctx.alerts?.otherHooks }),
    ...lintLaunchConfig(ctx.config),
    ...lintTalkWithoutMcp(ctx.config),
    ...lintRuntimeUnread(ctx.config),
    ...lintBlockedByUnread(ctx.blockedByUnread ?? null),
    ...lintStaffing(ctx.snapshot, ctx.members, ctx.config, ticketScope(ctx.config.launch?.ticket, ctx.stateDir), ctx.readySince ?? {}, ctx.now),
    ...lintChildNeedsMembers(ctx.needsBelow ?? null),
    ...lintNodeProof(ctx.config, ctx.nodeProofUnsigned ?? null, ctx.now),
    ...lintUserClipboard(ctx.config, ctx.isClipboardOpen === true),
    ...lintWorkerKeys(ctx.grants ?? null, ctx.config, ctx.now, ctx.madeKeys ?? []),
    ...lintOrphanGrants(ctx.grants ?? null, ctx.config, ctx.epicTeams ?? null),
    ...lintUnitSplit(ctx.config),
    ...lintOrgOperations(ctx.config),
    ...(ctx.org === undefined ? [] : [...lintOrg(ctx.org, ctx.config), ...lintOrgLead(ctx.config, ctx.org), ...lintRemovedAgents(ctx.requests ?? [], ctx.org)]),
    ...(ctx.otherTeams ?? []),
    ...lintLeadTold(ctx.leadTold ?? null, ctx.config),
    ...lintTicketLeadsTold(ctx.ticketTold ?? null, ctx.config),
  ]
  // A finding about a ticket that is for another team says so, and carries that team: its lead is told (the finding stays with the team that started the session and holds its records).
  const findings = addressTickets(unaddressed, ctx.ticketSessions ?? [], ctx.wholeBoard ?? ctx.snapshot ?? null, ctx.config.team?.value ?? null, orgUnitOf(ctx.config), epicUnitOf(ctx.config, ctx.org ?? null))
  // While the weekly budget is used the harness holds back new work on purpose, so an idle member is no finding.
  // The lead's freeze of new work holds work back in the same way: members that are idle under it are idle on purpose.
  const isHeld = ctx.budget?.team.state === 'over' || activeFreeze(ctx.freeze, ctx.now) !== null
  const stuck = new Set([...(ctx.turnErrors ?? []).map((error) => error.name), ...Object.entries(ctx.stuck ?? {}).filter(([, one]) => one.isReported).map(([name]) => name)])
  // A member stuck on an API error, or in a window that shows it is stuck, is reported as that, not as idle (assigning it work would not help).
  const reported = findings.filter((finding) => !((finding.rule === 'T-IDLE' && (isHeld || stuck.has(finding.subject) || standbyNames.has(finding.subject))) || (finding.rule === 'T-BUSY-UNTRACKED' && standbyNames.has(finding.subject))))
  // A T-IDLE acknowledgement that does not pass the check at creation (at most 1 hour, a fixed reason) does not silence the finding
  const { active, acked } = applyAcks(reported, ctx.acks.filter((ack) => isValidIdleAck(ack, ctx.config)), ctx.now)
  // A member that idles or stands by while ready work waits is reported on its own, unless its idleness is reported already (T-IDLE), it is stuck, or the budget holds the work back.
  const hasIdle = new Set(active.filter((finding) => finding.rule === 'T-IDLE').map((finding) => finding.subject))
  const unreadied = isHeld ? new Set(subordinates.map((member) => member.name)) : new Set([...hasIdle, ...stuck, ...handedWork])
  const waiting = lintReadyWaits(subordinates, onStandby, ctx.snapshot, ctx.config, workScope(ctx.config, ctx.stateDir, ctx.ticketSessions ?? [], ctx.snapshot ?? null), ctx.now, unreadied)
  return { active: [...active, ...waiting].toSorted(bySeverity), acked }
}

/** Combines the hook heartbeat and the session records. A member without a heartbeat is also known to be free. */
export function collectSignals(p: Paths, config: Config, now: Date, sessions: SessionDirectory, isReadOnly = false): readonly SessionSignal[] {
  const observed = sessions.signals()
  if (!isReadOnly) recordSessionStates(p, observed, new Set(teamNamesOf(config)), now)
  return withBackgroundWork([...observed, ...readHeartbeats(p, now)], readBackgrounds(p.memberBackground), now)
}

/** What the harness spent in the last hour, from the ledger the teams of this machine share; nothing when sharing is off. */
export function graphqlUseOf(now: Date, directory: string | null = sharedDir()): UseSummary {
  return summarizeUse(directory === null ? [] : readUse(directory), now)
}

/** The team values the teams of this machine have used the board with in the last two hours, from the ledger they share. */
export function teamsInUseOf(now: Date, directory: string | null = sharedDir()): readonly string[] {
  const since = now.getTime() - 2 * 60 * 60_000
  return directory === null ? [] : readUse(directory).filter((entry) => Date.parse(entry.at) >= since).map((entry) => entry.team)
}

/** What the harness counted in the hour that ends at `resetAt`: the hour GitHub counts, which is not the last sixty minutes unless the read is at its boundary. */
export function graphqlCountedBy(now: Date, directory: string | null = sharedDir()): (resetAt: string) => number {
  const entries = directory === null ? [] : readUse(directory)
  return (resetAt) => summarizeUse(entries, now, new Date(Date.parse(resetAt) - 60 * 60_000)).points
}

/** When a file was last written; null when it cannot be read. */
const modifiedAt = (path: string): Date | null => {
  try {
    return statSync(path).mtime
  } catch {
    return null
  }
}

/** `isReadOnly`: the context of a folder that is another team's, which is read and never written to (the activity of its sessions is not noted there). */
export function loadContext(p: Paths, config: Config, now: Date, sessions: SessionDirectory, snapshot?: Snapshot | null, dropOwnUid: number | undefined = process.getuid?.(), isReadOnly = false): LintContext {
  const names = teamNamesOf(config)
  const signals = collectSignals(p, config, now, sessions, isReadOnly)
  const machines = config.launch?.ticket?.machines ?? {}
  const remote = remoteNotes(readRemoteReports(p.remoteTicketSessions), now, (config.launch?.ticket?.remoteReportMinutes ?? DEFAULT_REMOTE_REPORT_MINUTES) * 60_000, (machine) => placementOf(machine, machines).machine?.user)
  // What a team's user wrote in a drop folder counts only for a ticket session of this machine, and the finding names that user.
  const userSessions = userSessionsOf(readTicketSessions(p.ticketSessions))
  const ticketNames = new Set(userSessions.keys())
  const teamUid = readTeamUid(p.dropTeamUid)
  // A folder that is only read (another team's, or this harness's own seen by the team's user) is not written to, and nothing is cleared out of its drop folders.
  const report = isReadOnly || p.isDropUser ? undefined : (text: string) => logError(p, 'drop', text)
  const funding = [...readFundingDirs(p.fundingDirs).claude, '~/.claude']
  const knownLogins = new Set([...funding, ...funding.map(expandHome)])
  const stateMarks = readStateMarks(p.memberStates)
  const board = snapshot === undefined ? loadSnapshot(p) : snapshot
  const scopes = sharedDir() === null ? null : readScopes(sharedDir() as string)
  const boardKey = scopes?.status === 'ok' ? scopes.records.get(p.dir)?.key : null
  return {
    snapshot: board,
    members: aggregateMembers(signals, names),
    acks: readJson<readonly Ack[]>(p.acks, []).map((ack) => ({ ...ack, rule: currentRuleName(ack.rule) })),
    config,
    now,
    history: config.sprint === undefined ? EMPTY_HISTORY : loadCountingHistory(p, now),
    ...(config.sprint === undefined || board === null ? {} : { busyMinutes: busyMinutesOf(p, config, board.items, now) }),
    dispatches: readDispatches(p),
    alerts: readAlertState(p),
    seen: readSeen(p),
    requests: readRequests(p),
    orgRequests: readOrgRequests(p),
    startFailures: readStartFailures(p.startFailures),
    view: viewHealth(p),
    continued: readContinued(p.memberContinued),
    graphqlCost: readCostRecord(p.graphqlCost),
    graphqlUse: graphqlUseOf(now),
    graphqlCounted: graphqlCountedBy(now),
    standby: readStandby(p.memberStandby),
    noticeAccount: readNoticeAccount(p.noticeState),
    scopes,
    wholeBoard: config.team === undefined || typeof boardKey !== 'string' ? null : (readWholeCopyOf(boardKey, sharedDir() as string)?.board ?? null),
    isLeadSeen: (stateDir, lead) => isLeadSeen(stateDir, lead, now),
    freeze: readFreeze(p.freeze),
    overThreshold: readOver(p.memberOver),
    memberSources: readMemberSources(p.memberSources),
    ticketSessions: readTicketSessions(p.ticketSessions),
    takenNotices: allTaken(takenDirOf(p.dir)),
    ...heldByOtherTeams(p, config, snapshot === undefined ? loadSnapshot(p) : snapshot, now),
    ticketsElsewhere: claimsOf(readTicketsElsewhere(p, now), now),
    stateDir: p.dir,
    stateMarks,
    ticketOrphans: readOrphans(p.ticketOrphans),
    knownLogins,
    authRefusals: [...readAuthRefusals(p.authRefusals, now), ...readAuthRefusals(p.dropAuthRefusals, now, true, ticketNames, (name) => userSessions.get(name), dropOwnUid, teamUid, report), ...remote.authRefusals],
    shellRuns: [...readShellRuns(p.shellRuns, now), ...readShellRuns(p.dropShellRuns, now, true, ticketNames, dropOwnUid, teamUid, report), ...remote.shellRuns],
    ticketCapacity: readCapacity(p.ticketCapacity),
    budget: currentBudget(readBudgetRecord(p.budget), now),
    turnErrors: findTurnErrors(signals, sessions, names, now),
    stuck: readStuck(p.memberStuck),
    watchHooks: sessions.watchHookTimeouts?.() ?? [],
    hookFiles: sessions.hookFiles?.(config.hookTools ?? []) ?? [],
    org: readOrg(p.talk, config, modifiedAt(configPath(p.dir))),
    grants: readGrantRecord(p.agentGrants),
    mainChecks: readMainRecord(p.mainChecks),
    readerGate: readReaderRecord(p.readerGate),
    madeKeys: readGrantFile(p.dir),
    epicTeams: epicTeamNames(config.launch?.ticket?.epics),
    missingImportFolders: missingImportFolders(config),
    nodeProofUnsigned: readJson<UnsignedRecord | null>(p.nodeProofUnsigned, null),
    readySince: readJson<ReadySince>(p.readySince, {}),
    needsBelow: readNeedsBelow(p, now),
    blockedByUnread: readJson<BlockedByUnread | null>(p.blockedByUnread, null),
    talkWaiting: readWaitingMessages(p.talk),
    talkUnanswered: readUnansweredMessages(p.talk, now, UNANSWERED_KEEP_MINUTES),
    talkDefinitionRefusal: readDefinitionRefusal(p.talk),
    refreshFailure: readRefreshFailure(p.refreshFailure),
    teamsInUse: teamsInUseOf(now),
    otherTeams: isReadOnly ? [] : readOtherTeams(p, config, now, sessions),
    leadTold: readJson<LeadToldRecord | null>(p.otherTold, null),
    ticketTold: readTicketTold(p.ticketTold),
  }
}
