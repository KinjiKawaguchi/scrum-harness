import { alertsOf } from '../../alerts/config.ts'
import type { Config } from '../../config.ts'
import { createHash } from 'node:crypto'
import type { BoardSource, EarlierRead, GraphqlAllowance, GraphqlCost, WholeBoard } from '../../ports/index.ts'
import { FetchError } from '../../board/fetch-log.ts'
import { watchedIssues } from '../../board/off-board-scope.ts'
import { scopeToTeam } from '../../board/team-scope.ts'
import type { BoardItem, OpenIssue, Snapshot } from '../../board/types.ts'
import type { GhRun } from './gh.ts'
import { itemNodeSelection, normalizeNodes, teamFieldOf, type RawNode } from './item-node.ts'
import { readMissingItems } from './off-board.ts'
import { canTakeFinished, filteredItemsQuery, readPartly } from './partial-read.ts'
import { assertTeamValue } from './team-field.ts'
import { relationsFor } from './relations.ts'
import { statusEventsFor, withStatusHistory } from './status-history.ts'

export function itemsQuery(config: Config): string {
  return `query($projectId:ID!, $endCursor:String){ rateLimit{ cost remaining limit resetAt } node(id:$projectId){ ... on ProjectV2 { items(first:100, after:$endCursor){
    totalCount pageInfo{ hasNextPage endCursor } nodes{ ${itemNodeSelection(config)} } } } } }`
}

type RawRateLimit = { readonly cost?: unknown; readonly remaining?: unknown; readonly limit?: unknown; readonly resetAt?: unknown }

/**
 * What reading the board's items cost: the points of every page added up, and what was left after the last one. Undefined when the pages do not say
 * (a host that has no rateLimit field).
 */
export function costOfPages(output: string): GraphqlCost | undefined {
  try {
    const pages = JSON.parse(output) as readonly { readonly data?: { readonly rateLimit?: RawRateLimit | null } | null }[]
    const limits = pages.flatMap((page) => (page?.data?.rateLimit === null || page?.data?.rateLimit === undefined ? [] : [page.data.rateLimit]))
    const last = limits.at(-1)
    if (last === undefined || typeof last.remaining !== 'number' || typeof last.limit !== 'number' || typeof last.resetAt !== 'string') return undefined
    return { cost: limits.reduce((sum, one) => sum + (typeof one.cost === 'number' ? one.cost : 0), 0), remaining: last.remaining, limit: last.limit, resetAt: last.resetAt }
  } catch {
    return undefined
  }
}


type RawPage = {
  readonly data?: { readonly node?: { readonly items?: { readonly totalCount?: unknown; readonly nodes?: unknown } | null } | null } | null
}

/** When fewer items are fetched than the total, the count and the ratio allowed for items that vanished from the board during fetching. */
const MISSING_TOLERANCE_COUNT = 3
const MISSING_TOLERANCE_RATIO = 0.01

/** If the share of issue and PR items whose content (number) cannot be read exceeds this ratio, the fetch is considered failed. */
const UNREADABLE_LIMIT = 0.5
/** The count sufficient for judging by ratio. On a board smaller than this, the ratio is not checked. */
const UNREADABLE_MIN_ITEMS = 10

/**
 * A failed fetch can come back as empty items or items with no content, without raising an exception. If written to the board copy as is,
 * every open issue would show up as "not on the board" (B-OFF-BOARD), so it is rejected before writing.
 */
function assertReadable(items: readonly BoardItem[], total: number, allowEmpty: boolean): void {
  const allowedMissing = Math.max(MISSING_TOLERANCE_COUNT, Math.floor(total * MISSING_TOLERANCE_RATIO))
  if (items.length < total - allowedMissing) {
    throw new Error(`Only ${items.length} of ${total} board items were fetched. Paging may have been cut short, so the board copy is not rewritten`)
  }
  if (items.length === 0 && !allowEmpty) throw new Error('The board has 0 items. The fetch may have failed, so the board copy is not rewritten')
  const contentItems = items.filter((item) => item.kind !== 'draft')
  const unreadable = contentItems.filter((item) => item.number === null).length
  if (contentItems.length >= UNREADABLE_MIN_ITEMS && unreadable / contentItems.length > UNREADABLE_LIMIT) {
    throw new Error(`The content of ${unreadable} of ${contentItems.length} issue and PR items cannot be read. Suspect the token's permissions. The board copy is not rewritten`)
  }
}

/** From the output of `gh api graphql --paginate --slurp`, extracts the board's items. Throws if the shape differs or the items cannot be read. */
export function parseItemPages(output: string, allowEmpty = false): readonly BoardItem[] {
  const pages: unknown = JSON.parse(output)
  if (!Array.isArray(pages) || pages.length === 0) {
    throw new Error(`The board fetch result is not an array of pages: ${output.slice(0, 200)}`)
  }
  const total = (pages[0] as RawPage | undefined)?.data?.node?.items?.totalCount
  if (typeof total !== 'number') throw new Error(`The board fetch result has no item total (totalCount): ${JSON.stringify(pages[0]).slice(0, 200)}`)
  const nodes = (pages as readonly RawPage[]).flatMap((page, index): readonly RawNode[] => {
    const found = page?.data?.node?.items?.nodes
    if (!Array.isArray(found)) {
      throw new Error(`Page ${index + 1} of the board fetch result has no list of items: ${JSON.stringify(page).slice(0, 200)}`)
    }
    return found as readonly RawNode[]
  })
  const items = normalizeNodes(nodes)
  assertReadable(items, total, allowEmpty)
  return items
}

/** About 2 points per page of 100. A board of 1000 items costs 20 points for all of them and takes ten-odd seconds. */
function parseOrCarry(raw: string, allowEmpty = false): readonly BoardItem[] {
  try {
    return parseItemPages(raw, allowEmpty)
  } catch (error) {
    throw new FetchError(error instanceof Error ? error.message : String(error), raw)
  }
}

type RawOpen = { number: number; author?: { login?: string }; labels?: readonly { name?: string }[]; assignees?: readonly { login?: string }[] }

const names = (list: readonly (string | undefined)[]): readonly string[] => list.flatMap((one) => (one === undefined ? [] : [one]))

/** For each configured repository, reads the numbers and authors of open issues or PRs, and the labels and assignees when the off-board scope filters on them. */
function listOpen(run: GhRun, kind: 'issue' | 'pr', config: Config): readonly OpenIssue[] {
  const fields = kind === 'issue' && config.offBoard?.scope === 'filter' ? 'number,author,labels,assignees' : 'number,author'
  return config.repos.flatMap((repo): readonly OpenIssue[] => {
    const raw = JSON.parse(run([kind, 'list', '-R', repo, '--state', 'open', '--limit', '1000', '--json', fields]))
    return (raw as readonly RawOpen[]).map((one) => ({
      repo,
      number: one.number,
      author: one.author?.login ?? null,
      ...(one.labels === undefined ? {} : { labels: names(one.labels.map((label) => label.name)) }),
      ...(one.assignees === undefined ? {} : { assignees: names(one.assignees.map((assignee) => assignee.login)) }),
    }))
  })
}

/** The board as it is read, before it is narrowed to a team. Does not depend on the team, so teams on one board can share it. */
export function readWholeBoard(run: GhRun, config: Config, now: Date = new Date(), earlier?: EarlierRead): WholeBoard {
  const partly = canTakeFinished(config, earlier, now) ? readPartly(config, earlier, (filter) => readFiltered(run, config, filter)) : null
  const raw = partly === null ? run(['api', 'graphql', '--paginate', '--slurp', '-f', `query=${itemsQuery(config)}`, '-F', `projectId=${config.projectId}`]) : null
  const pagedItems = partly?.items ?? parseOrCarry(raw ?? '')
  // Only the issues the scope watches are read, so a team in a large shared repository does not list or flag every other team's issue.
  const openIssues = config.offBoard?.scope === 'none' ? [] : watchedIssues(listOpen(run, 'issue', config), config.offBoard)
  // A PR is not a target of B-OFF-BOARD, so it is not put into the board copy's openIssues and is used only as a candidate to read and add.
  const openPullRequests = listOpen(run, 'pr', config)
  // An item on the board may appear neither in the list nor in the total (it can last for hours after it is added). Before flagging it as not on the board, read it one by one and add it.
  const cost = partly === null ? costOfPages(raw ?? '') : partly.cost
  return {
    items: [...pagedItems, ...readMissingItems(pagedItems, openIssues, config, run, openPullRequests)],
    openIssues,
    ...(cost === undefined ? {} : { cost }),
    fullReadAt: partly?.fullReadAt ?? now.toISOString(),
  }
}

/** The items the board's own filter lets through, every page of them. An empty answer is a read like another. */
function readFiltered(run: GhRun, config: Config, filter: string): { readonly items: readonly BoardItem[]; readonly cost: GraphqlCost | undefined } {
  const raw = run(['api', 'graphql', '--paginate', '--slurp', '-f', `query=${filteredItemsQuery(config)}`, '-F', `projectId=${config.projectId}`, '-f', `filter=${filter}`])
  return { items: parseOrCarry(raw, true), cost: costOfPages(raw) }
}

/** Narrows the whole board to the team and attaches what is the team's own (the Status changes of its In Progress issues). */
export function scopeWholeBoard(run: GhRun, config: Config, whole: WholeBoard, now: Date): Snapshot {
  // The whole board is read and checked first, then narrowed to the team, so a failed read is caught and another team's issues are not reported as off the board.
  const scoped = scopeToTeam(whole.items, whole.openIssues, config.team)
  return { fetchedAt: now.toISOString(), items: withStatusHistory(scoped.items, config, run), openIssues: scoped.openIssues }
}

/** The board copy with the options of the team field it was read with, when the board is narrowed to a team. */
const withTeamOptions = (snapshot: Snapshot, options: readonly string[] | undefined): Snapshot => (options === undefined ? snapshot : { ...snapshot, teamOptions: options })

export function fetchSnapshot(run: GhRun, config: Config, now: Date): Snapshot {
  const options = assertTeamValue(run, config)
  return withTeamOptions(scopeWholeBoard(run, config, readWholeBoard(run, config, now), now), options)
}

/** What is left of the hour's GraphQL points, from `gh api rate_limit` (which costs none). Null when it cannot be read. */
export function readAllowance(run: GhRun): GraphqlAllowance | null {
  try {
    const graphql = (JSON.parse(run(['api', 'rate_limit'])) as { resources?: { graphql?: { limit?: unknown; remaining?: unknown; reset?: unknown } } }).resources?.graphql
    if (typeof graphql?.limit !== 'number' || typeof graphql.remaining !== 'number' || typeof graphql.reset !== 'number') return null
    return { remaining: graphql.remaining, limit: graphql.limit, resetAt: new Date(graphql.reset * 1000).toISOString() }
  } catch {
    return null
  }
}

const short = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 6)

/**
 * What `shareKey` is made of, each input by a short hash (the values of a board and a team are in the configuration only), and what in the configuration changes what is asked
 * of each item (`itemsQuery`), as yes or no. Two teams whose keys differ differ in at least one of these; it says which, without saying what the values are.
 */
export function shareKeyParts(config: Config): Readonly<Record<string, string>> {
  const yes = (value: boolean): string => (value ? 'yes' : 'no')
  return {
    host: short(config.host ?? ''),
    project: short(config.projectId),
    repos: short([...config.repos].sort().join(',')),
    offBoard: short(JSON.stringify(config.offBoard ?? null)),
    query: short(itemsQuery(config)),
    dispatch: yes(config.dispatch?.enabled === true),
    alerts: yes(alertsOf(config).enabled),
    activity: yes(config.runtime?.activity === true),
    areas: yes(config.launch?.ticket?.areas !== undefined),
    teamField: yes(teamFieldOf(config) !== undefined),
    workType: yes(config.fields.workType !== undefined),
    sprint: yes(config.sprint !== undefined),
    points: yes(config.fields.points !== undefined),
    fieldNames: short(JSON.stringify([config.fields, teamFieldOf(config) ?? null, config.sprint?.pointsField ?? null, config.sprint?.overrunField ?? null, config.dispatch?.enabled === true ? config.dispatch.orderField : null])),
  }
}

/** What makes two teams' reads the same: the host, the board, what is asked of each item, the repositories, and the off-board scope. A team's own value is not in it. */
export function shareKey(config: Config): string {
  const parts = [config.host ?? '', config.projectId, itemsQuery(config), [...config.repos].sort().join(','), JSON.stringify(config.offBoard ?? null)]
  return createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 16)
}

/** Reads the GitHub Project board with gh. */
export function projectBoardSource(run: GhRun, config: Config): BoardSource {
  return {
    fetchSnapshot: (now) => fetchSnapshot(run, config, now),
    statusEvents: (items) => statusEventsFor(items, config, run),
    relations: (items) => relationsFor(items, run),
    shared: {
      key: shareKey(config),
      keyParts: shareKeyParts(config),
      readWhole: (now, earlier) => readWholeBoard(run, config, now, earlier),
      allowance: () => readAllowance(run),
      scope: (whole, now) => withTeamOptions(scopeWholeBoard(run, config, whole, now), assertTeamValue(run, config)),
    },
  }
}
