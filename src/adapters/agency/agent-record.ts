import { agentCheckOf, talkOf } from '../../agency-runtime/config.ts'
import type { Config } from '../../config.ts'
import type { AgentRecordReader, NodeRecord, RecordAnswer } from '../../ports/index.ts'
import { isTimeout, jsonOf, runAgency } from './run.ts'

/** A hook waits for this, and a watch looks every few seconds: a node that has not answered by then is waited for, not refused. */
const TIMEOUT_MS = 3000

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'
const isOptionalText = (value: unknown): value is string | undefined => value === undefined || typeof value === 'string'

/** The keys of the record the node prints (agency#1478), and no others: a record of another shape cannot be read. */
const RECORD_KEYS: readonly string[] = ['id', 'fromTeam', 'from', 'to', 'at', 'textSha256', 'takenAt', 'isHanded', 'isRefused']

/** The record as the node prints it, or null when it is of another shape: anything unexpected (another type, a key it does not have, a key missing) cannot be read, and is never a record. */
function recordOf(value: unknown): NodeRecord | null {
  if (!isObject(value) || !Object.keys(value).every((key) => RECORD_KEYS.includes(key))) return null
  const { id, fromTeam, from, to, at, textSha256, takenAt, isHanded, isRefused } = value
  if (![id, fromTeam, from, to, takenAt].every(isText) || !isOptionalText(at) || !isOptionalText(textSha256)) return null
  if (typeof isHanded !== 'boolean' || typeof isRefused !== 'boolean') return null
  return { id: id as string, fromTeam: fromTeam as string, from: from as string, to: to as string, takenAt: takenAt as string, isHanded, isRefused, ...(at === undefined ? {} : { at }), ...(textSha256 === undefined ? {} : { textSha256 }) }
}

/**
 * Asks `agency agent-message-record --org <org> --team <team> --id <id>`: one line of `{"record": {...}}` or `{"record": null}`, exit 0; a node that cannot read its
 * own file exits 1, which is `failed` and never an absent record. The program is a file of the user that others cannot write. Null when
 * messages are off or there is no `agentMessageCheck`.
 */
export function agencyAgentRecords(config: Config): AgentRecordReader | null {
  const talk = talkOf(config)
  const check = agentCheckOf(config)
  if (talk === null || check === null) return null
  const program = { command: [check.command], ...(check.dir === undefined ? {} : { dir: check.dir }) }
  return (id): RecordAnswer => {
    try {
      return answerOf(runAgency(program, ['agent-message-record', '--org', talk.org, '--team', talk.team, '--id', id], [0], TIMEOUT_MS).stdout)
    } catch (error) {
      return isTimeout(error) ? 'timeout' : 'failed'
    }
  }
}

/** What the program printed when it ended well. */
function answerOf(stdout: string): RecordAnswer {
  try {
    const answer = jsonOf(stdout)
    if (!isObject(answer) || Object.keys(answer).length !== 1 || !('record' in answer)) return 'unreadable'
    if (answer.record === null) return { record: null }
    const record = recordOf(answer.record)
    return record === null ? 'unreadable' : { record }
  } catch {
    return 'unreadable'
  }
}
