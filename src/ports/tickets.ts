import type { IssueComment } from './issue-thread.ts'

/** A comment on a ticket, with its author's relation to the repository. On a public repository anyone can write one. */
export type TicketComment = IssueComment & { readonly authorAssociation: string }

/** A ticket as the tracker holds it, for a session made for it to read. */
export type TicketRead = {
  readonly title: string
  readonly body: string
  readonly isOpen: boolean
  /** The author's relation to the repository, as the tracker states it (`OWNER`, `MEMBER`, `COLLABORATOR`, `CONTRIBUTOR`, `NONE`, ...); empty when it did not say */
  readonly authorAssociation: string
  /** In the order they were written */
  readonly comments: readonly TicketComment[]
  /** The branch the repository's work builds on when the ticket names no other */
  readonly defaultBranch: string
  /** The names of the ticket's labels; absent when the tracker did not say */
  readonly labels?: readonly string[]
}

/** A pull request as the code host holds it. `checks` is the result of each check by name, at the head. */
export type PullRequestRead = {
  readonly number: number
  readonly state: 'open' | 'merged' | 'closed'
  readonly labels: readonly string[]
  readonly checks: Readonly<Record<string, 'success' | 'failure' | 'pending'>>
  /** The commit at the head of the branch when it was read (for a merged pull request: the last one that was merged) */
  readonly headSha?: string
  /** Its words, as its author wrote them (`Closes #N`, `Part of #N`); absent when the host did not say */
  readonly body?: string
  /** Its comments, oldest first, with their authors: where the merge daemon says why it gave the pull request back */
  readonly comments?: readonly PullRequestComment[]
}

/** A comment on a pull request, and who wrote it (a login). On a public repository anyone can write one. */
export type PullRequestComment = { readonly author: string; readonly body: string }

/** The ticket that is the parent of another in the tracker's sub-issues: `repo` is the full name (`owner/name`). */
export type ParentRead = { readonly repo: string; readonly number: number }

/** Tickets and the pull requests made for them. `repo` is the full name (`owner/name`). */
export type TicketSource = {
  /** The ticket, or null when it cannot be read (it is not there, or the tracker did not answer) */
  readonly read: (repo: string, number: number) => TicketRead | null
  /** The newest pull request whose head is the branch: 'none' when there is none, null when it cannot be read */
  readonly pullRequestOf: (repo: string, branch: string) => PullRequestRead | 'none' | null
  /** The commit that GitHub says the branch of the repository ends at (40 hexadecimal characters), or null when it cannot be read */
  readonly baseCommitOf: (repo: string, branch: string) => string | null
}

/** The other teams of this machine, each with a state directory of its own. */
export type TeamHost = {
  /** Runs `scrum` with `argv` as the team whose state directory is `stateDir`, and waits for it. Never throws: a run that fails is `isOk: false` with the reason. */
  readonly run: (stateDir: string, argv: readonly string[]) => RemoteRun
}

/** A grant of an agent key on a node: which agent of which team holds it, whether it still works, and until when. */
export type GrantRead = { readonly fingerprint: string; readonly team: string; readonly agent: string; readonly state: string; readonly expiresAt: string }

/** The keys the node's owner granted to the agents of the teams a node runs (`agency agent-key list`). */
export type AgentGrants = {
  /** Every grant the node lists. Throws, with the reason, when the node cannot be asked. */
  readonly list: () => readonly GrantRead[]
}

/** What it takes to make the key of a team's ticket Worker on one machine. */
export type WorkerKeyPlan = {
  readonly agency: string
  /** The node's data directory on that machine, passed as `--dir`; none: the node's own default */
  readonly nodeDir?: string
  readonly file: string
  readonly org: string
  readonly team: string
  readonly worker: string
  /** The operating-system user that makes and owns the key file (through `sudo`); none: the harness's own user */
  readonly user?: string
}

/** The key of a Worker on this machine: the private half in a file, the public half given back. */
export type WorkerKeys = {
  /** Makes the key, the file not there before; returns the public half. Throws, with the reason, when it cannot. */
  readonly make: (plan: WorkerKeyPlan) => string
  /** Takes the private half away. null when the file is known to be gone; otherwise why it is not, with the command that takes it away by hand */
  readonly remove: (plan: WorkerKeyPlan) => string | null
}

/** How tickets are nested in the tracker: which ticket holds a ticket as one of its sub-issues. */
export type TicketTree = {
  /** The ticket's parent: 'none' when it has none, null when it cannot be read */
  readonly parentOf: (repo: string, number: number) => ParentRead | 'none' | null
}

/** A program run on another machine over `ssh`, and what it printed. */
export type RemoteRun = { readonly isOk: boolean; readonly output: string }

/** Another machine of the team. Reaching one is an external system, so a ticket's start is handed to it through here. */
export type RemoteHost = {
  /** Runs `command` (a program and its words, never a shell line) on `destination`, with `input` on its standard input, and waits for it. Never throws: an unreachable machine is `isOk: false` with the reason. */
  readonly run: (destination: string, command: readonly string[], input?: string) => RemoteRun
}

/** What is left in a worktree: nothing that would be lost when it is removed (`clean`), or work that is not committed and pushed (`unfinished`). */
export type WorktreeState = 'clean' | 'unfinished'

/** What became of a session's local branch once its pull request merged: deleted, because it ends where the merged head did; kept, because it holds commits that head does not; or there was none. */
export type BranchRemoval = 'removed' | 'kept' | 'none'

/** A process that was stopped because it ran in the folder of an ended session. */
export type StoppedProcess = { readonly pid: number; readonly name: string }

/** The worktrees of ticket sessions, in the clones of their repositories. */
export type Worktrees = {
  /**
   * Makes `dir` a worktree of the clone at `repoPath` on `branch`: as it is when the branch exists, else made from `startAt` when given (a commit that GitHub
   * named, so no ref of the clone decides what the worktree starts from), else from `base`, which is fetched by the address of `repo` when it is named. Throws when it cannot, and when the clone's git configuration runs a program.
   */
  readonly add: (request: { readonly repoPath: string; readonly dir: string; readonly branch: string; readonly base: string; readonly startAt?: string; readonly repo?: string }) => void
  /** Removes the worktree. Throws when it holds changes: removing never loses work. */
  readonly remove: (repoPath: string, dir: string) => void
  /**
   * The files and links of the worktree under `names` (folders and files, as paths from `dir`) that the common ancestor of the worktree's HEAD and the commit
   * `baseCommit` (one GitHub named) does not have as they are: whichever way they came to be there. An ancestor of a commit named by its hash is what it is, whatever
   * a session wrote in the clone. Empty when there are none; null when the commit, the ancestor or a file cannot be read.
   */
  readonly changedFrom: (dir: string, baseCommit: string, names: readonly string[]) => readonly string[] | null
  /**
   * Makes sure the clone at `repoPath` has the commit `commit` of the repository `repo` (`owner/name`): it fetches it from the repository's own https address, never
   * from a remote of the clone's configuration, when the clone does not have it. A commit is its hash, so one that is there is the one GitHub named. False when it cannot.
   */
  readonly fetchCommit: (repoPath: string, repo: string, commit: string) => boolean
  /** null when it cannot be read */
  readonly state: (dir: string) => WorktreeState | null
  /** When the commit the worktree's branch ends at was made (an ISO time), or null when it cannot be read */
  readonly headCommittedAt: (dir: string) => string | null
  /**
   * Removes what a removed worktree left in `dir` (a process that still ran there, or a file that could not be deleted at the time): a folder that is there and holds
   * no `.git`, so no work of git's. True when it removed one; false when there is none, or when `dir` is a worktree. Throws when it cannot remove it.
   */
  readonly removeLeftover: (dir: string) => boolean
  /**
   * Stops with TERM the processes of the user that run in `dir` or run a program from it, so that they do not hold the folder when it is removed. What it stopped, by
   * name and process id. Never throws.
   */
  /**
   * Removes the folder `path` and each sibling that is named like it with `-` and a letter after it (`agency-42` and `agency-42-mutants`, not `agency-42-7`), which
   * a session left (a build cache). Returns what it removed. Never throws: a folder that cannot be removed is left, and the next call tries again.
   */
  readonly removeScratch: (path: string) => readonly string[]
  readonly removeMergedBranch: (repoPath: string, branch: string, mergedHead: string) => BranchRemoval
  readonly stopProcessesIn: (dir: string) => readonly StoppedProcess[]
}
