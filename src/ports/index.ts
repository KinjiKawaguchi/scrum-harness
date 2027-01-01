import type { HookGap } from '../hooks-standing.ts'
import type { ActionReader, BoardSource, BoardWriter } from './board.ts'
import type { CodeHost } from './code-host.ts'
import type { IssueThread } from './issue-thread.ts'
import type { NoticeSource } from './notices.ts'
import type { AgentRecordReader } from './agent-record.ts'
import type { TimelineSender } from './timeline.ts'
import type { AgentMessenger } from './agent-messages.ts'
import type { BudgetReader } from './budget.ts'
import type { FundingLister, FundingPicker } from './funding.ts'
import type { ProductLauncher } from './launcher.ts'
import type { ProjectTrust } from './project-trust.ts'
import type { MachineProbe } from './machine-load.ts'
import type { MemberHost } from './members.ts'
import type { Product } from '../members/config.ts'
import type { ReaderGate } from './reader-gate.ts'
import type { PassCheckSource } from './pass-check.ts'
import type { PassPoster } from './pass-post.ts'
import type { MainChecks } from './main-checks.ts'
import type { SessionDirectory } from './sessions.ts'
import type { TicketMaker } from './ticket-maker.ts'
import type { AgentGrants, RemoteHost, WorkerKeys, TeamHost, TicketSource, TicketTree, Worktrees } from './tickets.ts'
import type { TranscriptSource } from './usage.ts'

export type { ActionReader, AddedIssue, OnBoard, BoardSource, BoardWriter, EarlierRead, GraphqlAllowance, GraphqlCost, ItemRelations, ToolCall, WholeBoard } from './board.ts'
export type { PassPoster, PullNow } from './pass-post.ts'
export type { CodeHost, LinkedBranch, LinkOutcome } from './code-host.ts'
export type { Conditional, NoticeSource } from './notices.ts'
export type { BodyThread, IssueBody, IssueComment, IssueThread } from './issue-thread.ts'
export type { ScheduledJob, ScheduleFile, Scheduler, ScheduleSetup } from './scheduler.ts'
export type { IssueRef, Placement, TicketMaker } from './ticket-maker.ts'
export type { AgentRecordReader, NodeRecord, RecordAnswer, RecordFailure } from './agent-record.ts'
export type { AgentMessageOutcome, AgentMessenger, AgentMessageSend } from './agent-messages.ts'
export type { BudgetLine, BudgetReader, BudgetState, BudgetStatus } from './budget.ts'
export type { FundingLister, FundingPick, FundingPicker, FundingSource, FundingTool } from './funding.ts'
export type { LaunchPlan, MemberHost } from './members.ts'
export type { MachineLoad, MachineProbe } from './machine-load.ts'
export type { LaunchRequest, ProductLauncher } from './launcher.ts'
export type { MainCheck, MainChecks, MainRead } from './main-checks.ts'
export type { ProjectTrust } from './project-trust.ts'
export type { HookFile, SessionDirectory, WatchHookTimeout, SessionEntry, TurnError } from './sessions.ts'
export type { AgentGrants, BranchRemoval, GrantRead, WorkerKeyPlan, WorkerKeys, PullRequestComment, ParentRead, PullRequestRead, RemoteHost, RemoteRun, StoppedProcess, TeamHost, TicketComment, TicketRead, TicketSource, TicketTree, WorktreeState, Worktrees } from './tickets.ts'
export type { SentMessage, Tokens, TranscriptFile, TranscriptScan, TranscriptSource, UsageRow } from './usage.ts'

/** Notifies the owner. Throws on failure. */
export type Notifier = (title: string, body: string) => void

/**
 * What the core asks of external systems. The core knows only this type and does not know which system implements it.
 * wiring.ts does the assembly, from the config.
 */
export type Ports = {
  readonly board: BoardSource
  readonly writer: BoardWriter
  readonly actions: ActionReader
  readonly issues: IssueThread
  readonly code: CodeHost
  /** Null when the team has no `mergeNotice` section: then no notice is read or made */
  readonly notices: NoticeSource | null
  readonly sessions: SessionDirectory
  readonly members: MemberHost
  /** Null when the team has no funding command */
  readonly funding: FundingPicker | null
  /** Null when the team has no funding command */
  readonly fundingSources: FundingLister | null
  /** Null when the team has no `launch.budget` */
  readonly budget: BudgetReader | null
  /** Null when the tracker cannot make a ticket (a board module replaces the GitHub tracker): then the runtime does not list `createTicket` */
  readonly ticketMaker: TicketMaker | null
  /** Null unless `launch.mcp.timeline` is true: then no timeline is sent */
  readonly timeline: TimelineSender | null
  /** Null when `runtime.talk` has no `agentMessageCheck` (or messages are off): then no agent message is taken or delivered */
  readonly agentRecords: AgentRecordReader | null
  /** What keeps the harness's hooks from running as an install writes them in a Claude Code configuration directory (a member under another login runs unguarded and unwatched without them); nothing where they stand */
  readonly hookGapsIn: (configDir: string) => readonly HookGap[]
  /** Whether the conversation of a session can be found under a Claude Code configuration directory (so that `--resume` works there) */
  readonly hasTranscriptIn: (configDir: string, sessionId: string) => boolean
  readonly launchers: Readonly<Record<Product, ProductLauncher>>
  /** The tickets and pull requests that ticket sessions are made for and ended by */
  readonly tickets: TicketSource
  /** The checks of a repository's main branch */
  readonly mainChecks: MainChecks
  /** The pull requests that a reader gate may hold back (see readergate/record.ts) */
  readonly readerGate: ReaderGate
  /** The state of a pull request, and the posting of a reader's PASS on it (see readergate/post.ts) */
  readonly passPoster: PassPoster
  readonly passCheck: PassCheckSource
  /** Which ticket a ticket is a sub-issue of */
  readonly ticketTree: TicketTree
  /** The worktrees of ticket sessions */
  readonly worktrees: Worktrees
  /** What the product asks about a worktree's imported files before a session starts */
  readonly projectTrust: ProjectTrust
  /** The keys of Workers made on this machine */
  readonly workerKeys: WorkerKeys
  /** Agent messages the harness writes as the team's Worker, with its key on this machine */
  readonly agentMessages: AgentMessenger
  /** Null when the team has no `launch.ticket.grants` */
  readonly grants: AgentGrants | null
  /** The other teams of this machine, which a ticket of their Epic is started by */
  readonly teams: TeamHost
  /** The other machines of the team, which a ticket that must run there is started on */
  readonly remote: RemoteHost
  /** How loaded this machine is, which decides whether another ticket session is started on it */
  readonly machine: MachineProbe
  readonly transcripts: TranscriptSource
  readonly notify: Notifier
}
