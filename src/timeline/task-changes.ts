/** The changes a call of the task list makes (`TaskCreate`, `TaskUpdate`). Only a task's subject and its line for the time it is done are read. */
import { TEXT_CHARACTERS, TITLE_CHARACTERS, wordsOf } from './words.ts'
import { unchanged, type Change, type Told, type ToldStep, type Turned } from './told.ts'

type Fields = Readonly<Record<string, unknown>>

export const fieldsOf = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {})

/** A task's number as the id of a step, or null when it cannot be one. */
const stepId = (task: unknown): string | null => (typeof task === 'string' && /^[a-z0-9-]{1,60}$/.test(task) ? `t${task}` : null)

const withheld = (isWithheld: boolean): { readonly isWithheld?: true } => (isWithheld ? { isWithheld: true } : {})

const withStep = (told: Told, id: string, step: ToldStep): Told => ({ ...told, steps: { ...told.steps, [id]: step } })

const withoutStep = (told: Told, id: string): Told => ({ ...told, steps: Object.fromEntries(Object.entries(told.steps).filter(([one]) => one !== id)) })

export function taskCreated(input: Fields, response: Fields, told: Told, root: string | null): Turned {
  const id = stepId(fieldsOf(response.task).id)
  if (id === null) return unchanged(told)
  const title = wordsOf(input.subject, TITLE_CHARACTERS, root)
  const now = wordsOf(input.activeForm, TEXT_CHARACTERS, root)
  const named = title.text === undefined ? {} : { title: title.text }
  const step: ToldStep = { ...named, ...(now.text === undefined ? {} : { now: now.text }), state: 'todo' }
  return { changes: [{ op: 'add', step: { id, ...named }, ...withheld(title.isWithheld || now.isWithheld) }], told: withStep(told, id, step) }
}

/** The new words of a task that was renamed, or given a new line: nothing when the call named neither. */
function renamed(id: string, input: Fields, told: Told, root: string | null): Turned {
  if (input.subject === undefined && input.activeForm === undefined) return unchanged(told)
  const title = wordsOf(input.subject, TITLE_CHARACTERS, root)
  const now = wordsOf(input.activeForm, TEXT_CHARACTERS, root)
  const before = told.steps[id] ?? { state: 'todo' }
  const step: ToldStep = { ...before, ...(title.text === undefined ? {} : { title: title.text }), ...(now.text === undefined ? {} : { now: now.text }) }
  const change: Change = { op: 'add', step: { id, ...(title.text === undefined ? {} : { title: title.text }) }, ...withheld(title.isWithheld || now.isWithheld) }
  return { changes: input.subject === undefined && !now.isWithheld ? [] : [change], told: withStep(told, id, step) }
}

/** The change a new status of a task makes. */
function moved(id: string, status: unknown, told: Told): Turned {
  const before = told.steps[id] ?? { state: 'todo' }
  if (status === 'in_progress') {
    const change: Change = { op: 'start', id, ...(before.now === undefined ? {} : { now: before.now }) }
    return { changes: [change], told: withStep(told, id, { ...before, state: 'doing' }) }
  }
  if (status === 'completed') return { changes: [{ op: 'done', id }], told: withStep(told, id, { ...before, state: 'done' }) }
  if (status === 'deleted') return { changes: [{ op: 'drop', id }], told: withoutStep(told, id) }
  if (status !== 'pending') return unchanged(told)
  const again: Change = { op: 'add', step: { id, state: 'todo', ...(before.title === undefined ? {} : { title: before.title }) } }
  return { changes: [again], told: withStep(told, id, { ...before, state: 'todo' }) }
}

export function taskUpdated(input: Fields, response: Fields, told: Told, root: string | null): Turned {
  const id = stepId(input.taskId)
  if (id === null || response.success === false) return unchanged(told)
  const first = renamed(id, input, told, root)
  const then = moved(id, input.status, first.told)
  return { changes: [...first.changes, ...then.changes], told: then.told }
}
