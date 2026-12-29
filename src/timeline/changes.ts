/**
 * The changes of an agent's timeline that one hook event makes (Agency's docs/protocol.md, "Timeline"). It reads a task's words and a background run's
 * description, and never a command, a file's content, an output, or a prompt other than the ids of a notice that a run ended.
 */
import { fieldsOf, taskCreated, taskUpdated } from './task-changes.ts'
import { unchanged, type Change, type Told, type Turned } from './told.ts'
import { TEXT_CHARACTERS, wordsOf } from './words.ts'

export type HookEventInput = Readonly<Record<string, unknown>>

/** The id of a background run as a change may carry it, or null. */
const runId = (value: unknown): string | null => (typeof value === 'string' && /^[a-z0-9-]{1,64}$/.test(value) ? value : null)

const after = (first: Turned, next: (told: Told) => Turned): Turned => {
  const then = next(first.told)
  return { changes: [...first.changes, ...then.changes], told: then.told }
}

/**
 * A session that waited, or whose turn had ended, is at work again. One that began or was taken up again also starts its steps under way: the node stopped
 * them at the `begin`, and only a `start` takes a stopped step up.
 */
function resumed(told: Told): Turned {
  const isResting = told.isWaiting || told.isPaused
  if (!isResting && !told.isStopped) return unchanged(told)
  const woken: readonly Change[] = isResting ? [{ op: 'resume' }] : []
  const underWay = told.isStopped ? Object.entries(told.steps).filter(([, step]) => step.state === 'doing') : []
  const started = underWay.map(([id, step]): Change => ({ op: 'start', id, ...(step.now === undefined ? {} : { now: step.now }) }))
  return { changes: [...woken, ...started], told: { ...told, isWaiting: false, isPaused: false, isStopped: false } }
}

function runStarted(id: string | null, description: unknown, told: Told, root: string | null): Turned {
  if (id === null || told.runs.includes(id)) return unchanged(told)
  const words = wordsOf(description, TEXT_CHARACTERS, root)
  const change: Change = { op: 'run', id, ...(words.text === undefined ? {} : { text: words.text }), ...(words.isWithheld ? { isWithheld: true } : {}) }
  return { changes: [change], told: { ...told, runs: [...told.runs, id] } }
}

function toolUsed(input: HookEventInput, told: Told, root: string | null): Turned {
  const toolInput = fieldsOf(input.tool_input)
  const response = fieldsOf(input.tool_response)
  if (input.tool_name === 'TaskCreate') return taskCreated(toolInput, response, told, root)
  if (input.tool_name === 'TaskUpdate') return taskUpdated(toolInput, response, told, root)
  if (input.tool_name === 'Agent') return response.isAsync === true ? runStarted(runId(response.agentId), toolInput.description, told, root) : unchanged(told)
  return runStarted(runId(response.backgroundTaskId), toolInput.description, told, root)
}

function runEnded(id: string | null, told: Told): Turned {
  if (id === null || !told.runs.includes(id)) return unchanged(told)
  return { changes: [{ op: 'ran', id }], told: { ...told, runs: told.runs.filter((one) => one !== id) } }
}

const NOTICE = /^<task-notification>/
const ENDED = /<status>(completed|failed|killed|stopped)<\/status>/
/** The statuses of a background run that is over. A run listed with any other goes on. */
const OVER: ReadonlySet<unknown> = new Set(['completed', 'failed', 'killed', 'stopped'])

/** The run that a notice of the agent's runtime says has ended: a background command's. */
function noticed(prompt: unknown, told: Told): Turned {
  if (typeof prompt !== 'string' || !NOTICE.test(prompt) || !ENDED.test(prompt)) return unchanged(told)
  return runEnded(runId(/<task-id>([a-z0-9-]{1,64})<\/task-id>/.exec(prompt)?.[1]), told)
}

/**
 * A call of a subagent is no part of its parent's plan. The one that hands its answer back ends its run; a run whose
 * end no hook hears of is ended by the list a turn's end is given.
 */
function subagentCalled(event: string, input: HookEventInput, told: Told): Turned {
  return event === 'PostToolUse' && input.tool_name === 'SubagentHandback' ? runEnded(runId(input.agent_id), told) : unchanged(told)
}

/** At the end of a turn: the runs that ended without a notice, and the steps that stay unfinished while nothing is done on them. */
function turnEnded(input: HookEventInput, told: Told): Turned {
  const listed = Array.isArray(input.background_tasks) ? input.background_tasks : null
  const live = new Set((listed ?? []).map(fieldsOf).filter((task) => !OVER.has(task.status)).map((task) => task.id))
  const runs = listed === null ? told.runs : told.runs.filter((id) => live.has(id))
  const ended: readonly Change[] = runs.length === told.runs.length ? [] : [{ op: 'running', runs: [...runs] }]
  const isLeft = !told.isPaused && Object.values(told.steps).some((step) => step.state === 'doing')
  const paused: readonly Change[] = isLeft ? [{ op: 'pause' }] : []
  if (ended.length === 0 && paused.length === 0) return unchanged(told)
  return { changes: [...ended, ...paused], told: { ...told, runs, isPaused: told.isPaused || isLeft } }
}

/** A `begin` or an `end` stops what the session was doing: its runs end with it, and after a `begin` its steps under way are to be started again. */
function bounded(op: 'begin' | 'end', told: Told): Turned {
  const isStopped = op === 'begin' && Object.values(told.steps).some((step) => step.state === 'doing')
  return { changes: [{ op }], told: { ...told, runs: [], isWaiting: false, isPaused: false, isStopped } }
}

function waiting(input: HookEventInput, told: Told): Turned {
  if (input.notification_type !== 'permission_prompt' || told.isWaiting) return unchanged(told)
  return { changes: [{ op: 'wait' }], told: { ...told, isWaiting: true } }
}

export function changesOf(event: string, input: HookEventInput, told: Told): Turned {
  if (input.agent_id !== undefined) return subagentCalled(event, input, told)
  const root = typeof input.cwd === 'string' ? input.cwd : null
  switch (event) {
    case 'PostToolUse':
      return after(resumed(told), (next) => toolUsed(input, next, root))
    case 'UserPromptSubmit':
      return after(resumed(told), (next) => noticed(input.prompt, next))
    case 'Stop':
      return turnEnded(input, told)
    case 'Notification':
      return waiting(input, told)
    // A compaction and a cleared context go on with the same work.
    case 'SessionStart':
      return input.source === 'startup' || input.source === 'resume' ? bounded('begin', told) : unchanged(told)
    case 'SessionEnd':
      return bounded('end', told)
    default:
      return unchanged(told)
  }
}
