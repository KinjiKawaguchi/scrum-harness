import { parsePriority, type Priority } from '../../board/priority.ts'
import type { BoardItem } from '../../board/types.ts'
import type { AddedIssue, OnBoard } from '../../ports/index.ts'
import type { Config } from '../../config.ts'
import { optionIdOf, singleSelectField, type SingleSelectField } from './field-options.ts'
import type { GhRun } from './gh.ts'

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

function requiredField(run: GhRun, config: Config, name: string): SingleSelectField {
  const field = singleSelectField(run, config, name)
  if (field === null) throw new Error(`the board has no single-select field "${name}"`)
  return field
}

function setOption(run: GhRun, config: Config, itemId: string, field: SingleSelectField, fieldName: string, option: string): void {
  run(['project', 'item-edit', '--project-id', config.projectId, '--id', itemId, '--field-id', field.id, '--single-select-option-id', optionIdOf(field, fieldName, option)])
}

/** Sets the team field of an item. The item then belongs to that team's part of the board. */
export function setItemTeam(run: GhRun, config: Config, item: BoardItem, team: string): void {
  const scope = config.team
  if (scope === undefined) throw new Error('there is no team section in the configuration, so there is no team field to set')
  setOption(run, config, item.itemId, requiredField(run, config, scope.field), scope.field, team)
}

/** Sets the board's priority field of an item to one of the five words (the option of that name, in any case), or clears it with null. */
export function setItemPriority(run: GhRun, config: Config, item: BoardItem, priority: Priority | null): void {
  setPriorityOf(run, config, item.itemId, priority)
}

/** The same for an item of the board that is known by its id on the board. */
export function setPriorityOf(run: GhRun, config: Config, itemId: string, priority: Priority | null): void {
  const name = config.fields.priority ?? 'Priority'
  const field = requiredField(run, config, name)
  if (priority === null) {
    run(['project', 'item-edit', '--project-id', config.projectId, '--id', itemId, '--field-id', field.id, '--clear'])
    return
  }
  const option = field.options.find((one) => parsePriority(one.name) === priority)
  if (option === undefined) throw new Error(`"${priority}" is not an option of the board's "${name}" field (${field.options.map((one) => one.name).join(', ')})`)
  run(['project', 'item-edit', '--project-id', config.projectId, '--id', itemId, '--field-id', field.id, '--single-select-option-id', option.id])
}

/** The value an item has in a single-select field of the board, or null when it has none. */
function currentValue(run: GhRun, itemId: string, fieldName: string): string | null {
  const query = `query($id:ID!){ node(id:$id){ ... on ProjectV2Item { status: fieldValueByName(name:"${fieldName}"){ ... on ProjectV2ItemFieldSingleSelectValue{ name } } } } }`
  const out = run(['api', 'graphql', '-f', `query=${query}`, '-f', `id=${itemId}`])
  return (JSON.parse(out) as { data?: { node?: { status?: { name?: string } | null } | null } }).data?.node?.status?.name ?? null
}

/**
 * Adds an issue to the board. A new item gets Status Backlog (an item that is already on the board keeps its Status) and, when the board is shared,
 * this team's value in the team field. Adding an issue that is already on the board is not an error. Answers the item's id on the board.
 */
export function addIssueToBoard(run: GhRun, config: Config, repo: string, number: number): string {
  if (!REPO.test(repo) || !Number.isInteger(number)) throw new Error(`not an issue: ${repo}#${number}`)
  const contentId = JSON.parse(run(['api', `repos/${repo}/issues/${number}`])).node_id
  if (typeof contentId !== 'string') throw new Error(`cannot read ${repo}#${number}`)
  const mutation = 'mutation($p:ID!,$c:ID!){ addProjectV2ItemById(input:{projectId:$p,contentId:$c}){ item{ id } } }'
  const itemId = JSON.parse(run(['api', 'graphql', '-f', `query=${mutation}`, '-f', `p=${config.projectId}`, '-f', `c=${contentId}`])).data?.addProjectV2ItemById?.item?.id
  if (typeof itemId !== 'string') throw new Error(`could not add ${repo}#${number} to the board`)
  if (currentValue(run, itemId, config.fields.status) === null) setOption(run, config, itemId, requiredField(run, config, config.fields.status), config.fields.status, config.statuses.backlog)
  const scope = config.team
  if (scope !== undefined) setOption(run, config, itemId, requiredField(run, config, scope.field), scope.field, scope.value)
  return itemId
}

/**
 * Adds an open issue that is not on the board yet: Status Backlog and, when the board is shared, this team's value in the team field. An issue that is on the board
 * already is left as it is and answers `onBoard`, with the team value it has, when it has a team value there (this team's or another's), and so is one that has a Status but no team value, except that this team's value is written
 * and `existing` says what the board held of it; one that is not open answers 'not-open', and a pull request 'not-issue'; neither is
 * added. It is what lets a member take an issue the copy has not seen, without taking it from another team.
 */
export function addNewIssueToBoard(run: GhRun, config: Config, repo: string, number: number): AddedIssue | OnBoard | 'not-open' | 'not-issue' {
  if (!REPO.test(repo) || !Number.isInteger(number)) throw new Error(`not an issue: ${repo}#${number}`)
  const issue = JSON.parse(run(['api', `repos/${repo}/issues/${number}`])) as { node_id?: unknown; title?: unknown; state?: unknown; user?: { login?: unknown } | null; assignees?: readonly ({ login?: unknown } | null)[]; pull_request?: unknown }
  if (typeof issue.node_id !== 'string') throw new Error(`cannot read ${repo}#${number}`)
  // The issues endpoint answers a pull request too (with a `pull_request` key); only an issue is added, and only an open one.
  if (issue.pull_request !== undefined) return 'not-issue'
  if (issue.state !== 'open') return 'not-open'
  const mutation = 'mutation($p:ID!,$c:ID!){ addProjectV2ItemById(input:{projectId:$p,contentId:$c}){ item{ id } } }'
  const itemId = JSON.parse(run(['api', 'graphql', '-f', `query=${mutation}`, '-f', `p=${config.projectId}`, '-f', `c=${issue.node_id}`])).data?.addProjectV2ItemById?.item?.id
  if (typeof itemId !== 'string') throw new Error(`could not add ${repo}#${number} to the board`)
  const scope = config.team
  const status = currentValue(run, itemId, config.fields.status)
  const team = scope === undefined ? null : currentValue(run, itemId, scope.field)
  const title = typeof issue.title === 'string' ? issue.title : ''
  const author = typeof issue.user?.login === 'string' ? issue.user.login : null
  // An item that has a Status but no team value is no team's: this team's value is written, and nothing else of it. A team value, this team's or another's, is never overwritten.
  if (scope !== undefined && team === null && status !== null) {
    setOption(run, config, itemId, requiredField(run, config, scope.field), scope.field, scope.value)
    const assignee = issue.assignees?.find((one) => typeof one?.login === 'string')?.login
    return { itemId, title, author, existing: { status, reason: currentValue(run, itemId, config.fields.reason), assignee: typeof assignee === 'string' ? assignee : null } }
  }
  if (status !== null || team !== null) return { onBoard: { team } }
  setOption(run, config, itemId, requiredField(run, config, config.fields.status), config.fields.status, config.statuses.backlog)
  if (scope !== undefined) setOption(run, config, itemId, requiredField(run, config, scope.field), scope.field, scope.value)
  // The board rules take an empty blocked reason as a finding, and the take rule as a block, so a new item starts with the reason None (where the board has the field as a choice).
  const reason = singleSelectField(run, config, config.fields.reason)
  if (reason !== null) setOption(run, config, itemId, reason, config.fields.reason, config.reasonNone)
  return { itemId, title, author }
}
