import { SCRUM_CLI } from '../cli-path.ts'
import { isAssignedTo, shortRepo, teamMemberNamed, type Config } from '../config.ts'
import { makeFinding, type Finding, type Severity } from '../findings/types.ts'
import { sharedTicketAgentOf } from '../tickets/shared-agent.ts'
import type { BoardItem, Snapshot } from './types.ts'

const DAY_MS = 24 * 60 * 60 * 1000

export function label(item: { readonly repo: string; readonly number: number | null; readonly ref?: string }): string {
  return item.ref ?? `${shortRepo(item.repo)}#${item.number ?? '?'}`
}

/** Whether an issue is an epic: it has sub-issues (the board's own read of them), or another item on the board names it as its parent. Nobody works on an epic itself. */
export function isEpic(item: BoardItem, items: readonly BoardItem[]): boolean {
  if ((item.subIssues ?? 0) > 0) return true
  const ref = label(item)
  return items.some((one) => one.epic === ref)
}

/**
 * How to fix it. If the script is configured, the command: with `scriptsTakeRepo`, the item as `<repository name>#<number>` (the way the finding's text names
 * it), whatever its repository; without it, the number alone, and only for an issue of the default repository, since that is all such a script can address (a bare
 * number is only an item of the repository the script defaults to, and the same number exists in other repositories of a shared board). Otherwise it is returned as text.
 */
export function fixWith(
  config: Config,
  item: { readonly repo: string; readonly number: number | null; readonly ref?: string },
  script: 'setStatus' | 'setReason' | 'setAssignee',
  args: string,
  fallback: string,
): string {
  const name = config.scripts[script]
  if (name === undefined || item.number === null) return fallback
  if (config.scriptsTakeRepo === true) return `${name} ${label(item)} ${args}`
  return item.repo === config.defaultRepo ? `${name} ${item.number} ${args}` : fallback
}

/** The command that makes the issue a sub-issue of the one its body names: the parent's repository is the item's own owner's, and the id is the issue's own (not its number). */
function makeParentCommand(item: BoardItem): string {
  const [parentRepo = '', parentNumber = ''] = (item.partOf ?? '').split('#')
  const owner = item.repo.split('/')[0] ?? ''
  return `gh api repos/${owner}/${parentRepo}/issues/${parentNumber}/sub_issues -F sub_issue_id=$(gh api repos/${item.repo}/issues/${item.number} --jq .id)`
}

type ItemRule = {
  readonly rule: string
  readonly severity: Severity
  readonly applies: (item: BoardItem, config: Config, now: Date) => boolean
  readonly message: (item: BoardItem, config: Config) => string
  readonly fix: (item: BoardItem, config: Config) => string | undefined
}

const isOpenIssue = (item: BoardItem): boolean => item.kind === 'issue' && item.state === 'OPEN'
const isStopped = (item: BoardItem, config: Config): boolean =>
  item.reason !== null && item.reason !== config.reasonNone

function daysSince(date: string, now: Date): number {
  return Math.floor((now.getTime() - Date.parse(`${date}T00:00:00+09:00`)) / DAY_MS)
}

const ITEM_RULES: readonly ItemRule[] = [
  {
    rule: 'B-DOING-NO-ASSIGNEE',
    severity: 'high',
    applies: (item, config) => isOpenIssue(item) && item.status === config.statuses.doing && item.assignee === null,
    message: (item) => `${label(item)} is In Progress but has no assignee`,
    fix: (item, config) => fixWith(config, item, 'setAssignee', '<assignee>', 'Assign it, or move it back to Backlog if you cannot decide'),
  },
  {
    rule: 'B-NO-TEAM',
    severity: 'medium',
    applies: (item, config) => config.team?.adoptsUnassigned === true && isOpenIssue(item) && item.team === null,
    message: (item) => `${label(item)} is on the board but has no team`,
    fix: (item) => `${SCRUM_CLI} board move ${label(item)} --team <name>`,
  },
  {
    rule: 'B-CLOSED-NOT-DONE',
    severity: 'medium',
    applies: (item, config) => item.kind === 'issue' && item.state === 'CLOSED' && item.status !== config.statuses.done,
    message: (item) => `${label(item)} is closed but its Status is ${item.status ?? 'empty'}`,
    fix: (item, config) => fixWith(config, item, 'setStatus', config.statuses.done, `Set Status to ${config.statuses.done}`),
  },
  {
    rule: 'B-OPEN-DONE',
    severity: 'medium',
    applies: (item, config) => isOpenIssue(item) && item.status === config.statuses.done,
    message: (item) => `${label(item)} is open but Done`,
    fix: () => 'Close it, or move it back to In Progress or Backlog',
  },
  {
    rule: 'B-PARENT-MISSING',
    severity: 'medium',
    applies: (item) => isOpenIssue(item) && item.partOf !== undefined && item.partOf !== null && item.epic === null && item.partOf !== label(item),
    message: (item) => `${label(item)} says it is part of ${item.partOf}, but it has no parent issue, so its completion counts for no epic`,
    fix: (item) => makeParentCommand(item),
  },
  {
    rule: 'B-EPIC-ALL-CLOSED',
    severity: 'low',
    applies: (item) => isOpenIssue(item) && (item.subIssues ?? 0) > 0 && item.subIssuesCompleted === item.subIssues,
    message: (item) => `${label(item)} is open, and every one of its ${item.subIssues} sub-issues is closed: it is ready to close, or work that belongs to it is not filed under it`,
    fix: (item) => `Close it, or file the missing work with "Part of #${item.number}" in its body (see B-PARENT-MISSING)`,
  },
  {
    rule: 'B-PR-STATUS',
    severity: 'medium',
    applies: (item) => item.kind === 'pr' && item.status !== null,
    message: (item) => `PR ${label(item)} has a Status (${item.status}). A PR must not have a Status`,
    fix: (item, config) =>
      `${config.host === undefined ? '' : `GH_HOST=${config.host} `}gh project item-edit --project-id ${config.projectId} --id ${item.itemId} --field-id ${config.statusFieldId} --clear`,
  },
  {
    rule: 'B-NO-STATUS',
    severity: 'medium',
    applies: (item) => isOpenIssue(item) && item.status === null,
    message: (item) => `${label(item)} has no Status`,
    fix: (item, config) => fixWith(config, item, 'setStatus', config.statuses.backlog, `Set Status to ${config.statuses.backlog}`),
  },
  {
    rule: 'B-NEXT-BLOCKED',
    severity: 'medium',
    applies: (item, config) => isOpenIssue(item) && item.status === config.statuses.next && isStopped(item, config),
    message: (item) => `${label(item)} is in Next but blocked (${item.derived === undefined ? item.reason : `${item.reason}, by ${item.derived.by.join(', ')}${item.derived.isStale ? ', from an earlier read' : ''}`})`,
    fix: (item, config) => fixWith(config, item, 'setStatus', config.statuses.backlog, `Set Status to ${config.statuses.backlog}`),
  },
  {
    rule: 'B-JUDGE-OWNER',
    severity: 'medium',
    applies: (item, config) =>
      isOpenIssue(item) && item.derived === undefined && item.reason === config.reasonJudge && item.owner !== config.ownerUser,
    message: (item, config) =>
      `${label(item)} is blocked on "${config.reasonJudge}" but its Owner is ${item.owner ?? 'empty'} (it does not show in ${config.ownerLabel}'s view)`,
    fix: (_item, config) => `Set Owner to ${config.ownerUser}`,
  },
  {
    rule: 'B-SINCE-MISSING',
    severity: 'medium',
    applies: (item, config) => isOpenIssue(item) && isStopped(item, config) && item.since === null,
    message: (item) => `${label(item)} is blocked (${item.reason}) but has no blocked-since date`,
    fix: (item, config) => fixWith(config, item, 'setReason', `${item.reason} <YYYY-MM-DD>`, 'Set the date the block began'),
  },
  {
    rule: 'B-REASON-MISSING',
    severity: 'low',
    applies: (item) => isOpenIssue(item) && item.reason === null,
    message: (item) => `${label(item)} has no blocked reason`,
    fix: (item, config) => fixWith(config, item, 'setReason', config.reasonNone, `Set the blocked reason to ${config.reasonNone}`),
  },
  {
    rule: 'B-SINCE-STRAY',
    severity: 'low',
    applies: (item, config) => isOpenIssue(item) && item.reason === config.reasonNone && item.since !== null,
    message: (item) => `${label(item)} is not blocked but still has a blocked-since date (${item.since})`,
    fix: (item, config) => fixWith(config, item, 'setReason', config.reasonNone, 'Clear the blocked-since date'),
  },
  {
    rule: 'B-BLOCK-STALE',
    severity: 'low',
    applies: (item, config, now) =>
      isOpenIssue(item) &&
      isStopped(item, config) &&
      item.since !== null &&
      daysSince(item.since, now) > config.staleBlockDays,
    message: (item) => `${label(item)} has been blocked since ${item.since} (${item.reason}). Review it`,
    fix: () => 'Check what it waits for, and move it back to Backlog if there is no prospect',
  },
]

function lintItem(item: BoardItem, config: Config, now: Date): readonly Finding[] {
  return ITEM_RULES.filter((rule) => rule.applies(item, config, now)).map((rule) =>
    makeFinding({
      rule: rule.rule,
      subject: label(item),
      severity: rule.severity,
      message: rule.message(item, config),
      fix: rule.fix(item, config),
    }),
  )
}

function lintWip(items: readonly BoardItem[], config: Config): readonly Finding[] {
  const doing = items.filter((item) => isOpenIssue(item) && item.status === config.statuses.doing && !isEpic(item, items))
  if (doing.length <= config.wipLimit) return []
  return [
    makeFinding({
      rule: 'B-WIP-OVER',
      subject: 'board',
      severity: 'high',
      message: `${doing.length} items are In Progress, over the limit of ${config.wipLimit}: ${doing.map(label).join(' ')}`,
      fix: 'Start with the blocked ones, and move those without a prospect back to Backlog',
    }),
  ]
}

/**
 * B-DOING-MANY: one person of the team (the lead or a member) holds two or more open In Progress items that are not epics. Work in progress has one owner who is working on
 * it, so one finding for each such person names the items and gives, for each, the command that puts it back to Next; which one the person keeps is theirs to say. An item held
 * by someone who is not of the team (a Worker or a member of another team, a login) is not counted: the way out is for the lead of the team the holder is of, and the team that runs
 * a Worker's sessions says what is wrong with their items (M-TICKET-STATE, T-DOING-UNTOUCHED).
 */
function lintDoingMany(items: readonly BoardItem[], config: Config): readonly Finding[] {
  // The ticket sessions share one assignee (the team's ticket agent), and each works on its own item: they are judged by M-TICKET-STATE, one session at a time.
  const ticketAgent = sharedTicketAgentOf(config)
  const doing = items.filter((item) => isOpenIssue(item) && item.status === config.statuses.doing && item.assignee !== null && !isAssignedTo(item.assignee, ticketAgent) && !isEpic(item, items))
  // Each person is counted under the name the configuration gives them, so the same person spelled two ways on the board is one.
  const byPerson = new Map<string, BoardItem[]>()
  for (const item of doing) {
    const person = teamMemberNamed(config, item.assignee ?? '')
    if (person !== undefined) byPerson.set(person, [...(byPerson.get(person) ?? []), item])
  }
  return [...byPerson.entries()]
    .filter(([, held]) => held.length >= 2)
    .map(([person, held]) => {
      const back = held.map((item) => `${label(item)}: ${fixWith(config, item, 'setStatus', config.statuses.next, `Set Status to ${config.statuses.next}`)}`).join(' | ')
      return makeFinding({
        rule: 'B-DOING-MANY',
        subject: person,
        severity: 'medium',
        message: `${person} holds ${held.length} In Progress items: ${held.map(label).join(' ')}. Work in progress has one owner who is working on it`,
        fix: `Keep the one ${person} is working on and put each other back (${back})`,
      })
    })
}

function lintOffBoard(snapshot: Snapshot, config: Config): readonly Finding[] {
  const onBoard = new Set(snapshot.items.map(label))
  return snapshot.openIssues
    .filter((open) => !config.excludeAuthors.includes(open.author ?? ''))
    .filter((open) => !onBoard.has(label(open)))
    .map((open) =>
      makeFinding({
        rule: 'B-OFF-BOARD',
        subject: label(open),
        severity: 'medium',
        message: `${label(open)} is open but not on the board`,
        fix: config.team === undefined ? fixWith(config, open, 'setStatus', config.statuses.backlog, `Add it to the board and set Status to ${config.statuses.backlog}`) : `${SCRUM_CLI} board add ${label(open)}`,
      }),
    )
}

const isUnreadable = (item: BoardItem): boolean => item.kind !== 'draft' && item.number === null

function unreadableFinding(count: number): Finding {
  return makeFinding({
    rule: 'B-UNREADABLE',
    subject: 'board',
    severity: 'medium',
    message: `The content (number) of issues and PRs cannot be read for ${count} board items. A fetch problem or missing permission is suspected. The check for issues missing from the board (B-OFF-BOARD) is paused`,
    fix: `Refresh with ${SCRUM_CLI} refresh. If it continues, see fetch-failed-* and errors.log in ~/.claude/scrum/log/`,
  })
}

/**
 * If there are items whose content cannot be read, it cannot be judged which issues are on the board. In that case B-OFF-BOARD is not raised, and
 * the unreadability is made into a single finding.
 */
/**
 * The board's findings. `held` holds the labels of the items a running ticket session works on (of this team or another team of the machine): the session's own record says who works
 * on such an item, and M-TICKET-STATE of the team that runs it says what is wrong with the board's copy of it, so the board rules that judge the assignee (B-DOING-NO-ASSIGNEE
 * and B-DOING-MANY) leave it out.
 */
export function lintBoard(snapshot: Snapshot, config: Config, now: Date, held: ReadonlySet<string> = new Set()): readonly Finding[] {
  const items = snapshot.items.filter((item) => !config.excludeAuthors.includes(item.author ?? ''))
  const unreadable = items.filter(isUnreadable).length
  const readable = items.filter((item) => !isUnreadable(item))
  const offBoard = unreadable > 0 ? [unreadableFinding(unreadable)] : lintOffBoard(snapshot, config)
  const ofPeople = (item: BoardItem): readonly Finding[] => lintItem(item, config, now).filter((finding) => !(held.has(label(item)) && finding.rule === 'B-DOING-NO-ASSIGNEE'))
  return [...lintWip(readable, config), ...lintDoingMany(readable.filter((item) => !held.has(label(item))), config), ...readable.flatMap(ofPeople), ...offBoard]
}
