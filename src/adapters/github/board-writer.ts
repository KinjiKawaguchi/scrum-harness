import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { label } from '../../board/rules.ts'
import type { BoardItem } from '../../board/types.ts'
import { dispatchOf, type Config } from '../../config.ts'
import type { BoardWriter } from '../../ports/index.ts'
import type { Mark } from '../../sprint/marks.ts'
import { ghEnv, type GhRun } from './gh.ts'
import { addFieldOption } from './add-option.ts'
import { addIssueToBoard, addNewIssueToBoard, setItemPriority, setItemTeam } from './team-writer.ts'

/** Runs the script that rewrites the board. Throws on failure. */
export type Exec = (script: string, args: readonly string[]) => void

const SCRIPT_TIMEOUT_MS = 60_000

function scriptPath(config: Config, script: string): string {
  const dir = dispatchOf(config).scriptDir
  if (dir === undefined) return script
  return join(dir.startsWith('~/') ? join(homedir(), dir.slice(2)) : dir, script)
}

/** What a script said on its standard error, in one line that fits a message: the reason the script gives for failing. Empty when it said nothing. */
const reasonOf = (error: unknown): string => {
  const said = (error as { readonly stderr?: unknown }).stderr
  const first = (typeof said === 'string' ? said : Buffer.isBuffer(said) ? said.toString('utf8') : '').split('\n').find((line) => line.trim() !== '')
  return first === undefined ? '' : first.trim().slice(0, 200)
}

export function realExec(config: Config): Exec {
  return (script, args) => {
    try {
      execFileSync(scriptPath(config, script), [...args], { timeout: SCRIPT_TIMEOUT_MS, stdio: ['ignore', 'ignore', 'pipe'], env: ghEnv(config.host) })
    } catch (error) {
      const reason = reasonOf(error)
      throw new Error(`${error instanceof Error ? error.message.split('\n')[0] : String(error)}${reason === '' ? '' : `: ${reason}`}`, { cause: error })
    }
  }
}

function fieldId(run: GhRun, config: Config, fieldName: string): string {
  const query = 'query($id:ID!, $name:String!){ node(id:$id){ ... on ProjectV2 { field(name:$name){ ... on ProjectV2FieldCommon{ id } } } } }'
  const out = run(['api', 'graphql', '-f', `query=${query}`, '-F', `id=${config.projectId}`, '-f', `name=${fieldName}`, '--jq', '.data.node.field.id'])
  const id = out.trim()
  if (id === '' || id === 'null') throw new Error(`the board has no field "${fieldName}"`)
  return id
}

/** Writes the planned values into the board's "Overrun" field. A single failure does not stop it; it returns the ones that failed. */
export function applyMarks(run: GhRun, marks: readonly Mark[], config: Config): readonly string[] {
  const fieldName = config.sprint?.overrunField
  if (fieldName === undefined || marks.length === 0) return []
  const id = fieldId(run, config, fieldName)
  return marks.flatMap((mark) => {
    const value = mark.value === null ? ['--clear'] : ['--number', String(mark.value)]
    try {
      run(['project', 'item-edit', '--project-id', config.projectId, '--id', mark.itemId, '--field-id', id, ...value])
      return []
    } catch (error) {
      return [`${mark.label}: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`]
    }
  })
}

/** Writes an item's story points into the board's points field. Throws when the board has no such field or the write fails. */
function writePoints(run: GhRun, config: Config, item: BoardItem, points: number): void {
  const fieldName = config.sprint?.pointsField
  if (fieldName === undefined) throw new Error('there is no sprint section in the configuration, so there is no points field')
  run(['project', 'item-edit', '--project-id', config.projectId, '--id', item.itemId, '--field-id', fieldId(run, config, fieldName), '--number', String(points)])
}

/**
 * The item as the configured scripts take it. A bare number is only an item of the repository the script defaults to (`defaultRepo`), and the same number exists in
 * the other repositories of a shared board, so a script that takes only numbers is never given the number of an item of another repository: it would write to the
 * item of that number in its own repository (and add it to the board when it is not there). With `scriptsTakeRepo` the item goes as `<repository name>#<number>`,
 * whatever its repository (the same rule as the fix the board rules print, `fixWith`).
 */
function itemArgument(config: Config, item: BoardItem): string {
  if (item.number === null) throw new Error(`cannot write to an item without a number: ${item.title}`)
  if (config.scriptsTakeRepo === true) return label(item)
  if (item.repo === config.defaultRepo) return String(item.number)
  throw new Error(`the scripts take only a number of ${config.defaultRepo}, so they cannot write to ${label(item)}: set scriptsTakeRepo in the configuration if they take <repository name>#<number>`)
}

/**
 * The assignee and Status are written with the configured scripts (scripts.setAssignee, scripts.setStatus). If either is missing, writing is impossible (canAssign is false).
 * The overrun is written with gh project item-edit.
 */
export function githubBoardWriter(config: Config, exec: Exec, run: GhRun): BoardWriter {
  const { setStatus, setAssignee, setReason } = config.scripts
  return {
    canAssign: setStatus !== undefined && setAssignee !== undefined,
    canSetStatus: setStatus !== undefined,
    assign: (item, member) => {
      if (setAssignee === undefined) throw new Error('scripts.setAssignee is not configured')
      exec(setAssignee, [itemArgument(config, item), member])
    },
    setStatus: (item, status) => {
      if (setStatus === undefined) throw new Error('scripts.setStatus is not configured')
      exec(setStatus, [itemArgument(config, item), status])
    },
    canSetReason: setReason !== undefined,
    setReason: (item, reason) => {
      if (setReason === undefined) throw new Error('scripts.setReason is not configured')
      exec(setReason, [itemArgument(config, item), reason])
    },
    addToBoard: (repo, number) => addIssueToBoard(run, config, repo, number),
    addNewToBoard: (repo, number) => addNewIssueToBoard(run, config, repo, number),
    addAssigneeOption: (name) => addFieldOption(run, config, config.fields.assignee, name),
    setTeam: (item, team) => setItemTeam(run, config, item, team),
    setPriority: (item, priority) => setItemPriority(run, config, item, priority),
    ...(config.sprint === undefined ? {} : { setPoints: (item: BoardItem, points: number) => writePoints(run, config, item, points) }),
    writeOverrun: (marks) => applyMarks(run, marks, config),
  }
}
