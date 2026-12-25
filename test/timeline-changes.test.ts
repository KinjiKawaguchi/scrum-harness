import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changesOf, type HookEventInput } from '../src/timeline/changes.ts'
import { MOST_PLAN_STEPS, NOTHING_TOLD, planOf, type Change, type Told } from '../src/timeline/told.ts'

const create = (id: string, subject: string, activeForm?: string): HookEventInput => ({
  tool_name: 'TaskCreate',
  tool_input: { subject, description: 'never read', ...(activeForm === undefined ? {} : { activeForm }) },
  tool_response: { task: { id, subject } },
})
const update = (taskId: string, fields: Record<string, unknown>): HookEventInput => ({ tool_name: 'TaskUpdate', tool_input: { taskId, ...fields }, tool_response: { success: true } })
const background = (id: string, description: string): HookEventInput => ({
  tool_name: 'Bash',
  tool_input: { command: 'never read', description, run_in_background: true },
  tool_response: { backgroundTaskId: id, stdout: 'never read' },
})

/** The changes of each event in turn, and what is told after the last. */
function played(events: readonly (readonly [string, HookEventInput])[], told: Told = NOTHING_TOLD): { changes: Change[][]; told: Told } {
  const changes: Change[][] = []
  let now = told
  for (const [event, input] of events) {
    const turned = changesOf(event, input, now)
    changes.push([...turned.changes])
    now = turned.told
  }
  return { changes, told: now }
}

test('a task is added, started with its line, and done', () => {
  const { changes } = played([
    ['PostToolUse', create('1', 'Write the test', 'Writing the test')],
    ['PostToolUse', update('1', { status: 'in_progress' })],
    ['PostToolUse', update('1', { status: 'completed' })],
  ])
  assert.deepEqual(changes, [
    [{ op: 'add', step: { id: 't1', title: 'Write the test' } }],
    [{ op: 'start', id: 't1', now: 'Writing the test' }],
    [{ op: 'done', id: 't1' }],
  ])
})

test('a task that is renamed, put back and deleted', () => {
  const { changes, told } = played([
    ['PostToolUse', create('2', 'Read the spec')],
    ['PostToolUse', update('2', { subject: 'Read the protocol', status: 'in_progress' })],
    ['PostToolUse', update('2', { status: 'pending' })],
    ['PostToolUse', update('2', { status: 'deleted' })],
  ])
  assert.deepEqual(changes.slice(1), [
    [{ op: 'add', step: { id: 't2', title: 'Read the protocol' } }, { op: 'start', id: 't2' }],
    [{ op: 'add', step: { id: 't2', state: 'todo', title: 'Read the protocol' } }],
    [{ op: 'drop', id: 't2' }],
  ])
  assert.deepEqual(told.steps, {})
})

test('a title that may not be carried is left out, and the change still counts', () => {
  const { changes } = played([['PostToolUse', create('1', 'Run cd app && make')]])
  assert.deepEqual(changes, [[{ op: 'add', step: { id: 't1' }, isWithheld: true }]])
})

test('a call that failed, one of a subagent and an ordinary one change nothing', () => {
  const { changes, told } = played([
    ['PostToolUse', { ...update('1', { status: 'completed' }), tool_response: { success: false } }],
    ['PostToolUse', { ...create('1', 'A step of a subagent'), agent_id: 'a1' }],
    ['PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: { stdout: '' } }],
    ['PostToolUse', create('Not An Id', 'x')],
  ])
  assert.deepEqual(changes, [[], [], [], []])
  assert.deepEqual(told, NOTHING_TOLD)
})

test('a background run begins with its description and ends with the notice of it', () => {
  const notice = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>'
  const { changes, told } = played([
    ['PostToolUse', background('b1', 'Run the tests')],
    ['UserPromptSubmit', { prompt: 'please run b1' }],
    ['UserPromptSubmit', { prompt: notice }],
    ['UserPromptSubmit', { prompt: notice }],
  ])
  assert.deepEqual(changes, [[{ op: 'run', id: 'b1', text: 'Run the tests' }], [], [{ op: 'ran', id: 'b1' }], []])
  assert.deepEqual(told.runs, [])
})

test('a subagent is a run only when it goes on by itself', () => {
  const agent = (isAsync: boolean): HookEventInput => ({ tool_name: 'Agent', tool_input: { description: 'Review the diff', prompt: 'never read' }, tool_response: { isAsync, agentId: 'a9' } })
  assert.deepEqual(played([['PostToolUse', agent(false)]]).changes, [[]])
  assert.deepEqual(played([['PostToolUse', agent(true)]]).changes, [[{ op: 'run', id: 'a9', text: 'Review the diff' }]])
})

test('a subagent that hands its answer back ends its run, and its other calls change nothing', () => {
  const running: Told = { ...NOTHING_TOLD, runs: ['a9'] }
  const call = (tool_name: string, agent_id: string): HookEventInput => ({ tool_name, agent_id, tool_input: {}, tool_response: { success: true } })
  assert.deepEqual(changesOf('PostToolUse', call('Read', 'a9'), running), { changes: [], told: running })
  assert.deepEqual(changesOf('PostToolUse', call('SubagentHandback', 'a8'), running).changes, [])
  assert.deepEqual(changesOf('PostToolUse', call('SubagentHandback', 'a9'), running), { changes: [{ op: 'ran', id: 'a9' }], told: NOTHING_TOLD })
})

test('the end of a turn ends the runs the runtime no longer lists and pauses a step left under way, once', () => {
  const { changes } = played([
    ['PostToolUse', create('1', 'Build')],
    ['PostToolUse', update('1', { status: 'in_progress' })],
    ['PostToolUse', background('b1', 'Build it')],
    ['PostToolUse', background('b2', 'Watch it')],
    ['Stop', { background_tasks: [{ id: 'b2', status: 'running' }] }],
    ['Stop', { background_tasks: [{ id: 'b2', status: 'running' }] }],
    ['UserPromptSubmit', { prompt: 'go on' }],
  ])
  assert.deepEqual(changes.slice(4), [[{ op: 'running', runs: ['b2'] }, { op: 'pause' }], [], [{ op: 'resume' }]])
})

test('a turn that ends with no list keeps the runs, and with nothing under way says nothing', () => {
  const { changes, told } = played([['PostToolUse', background('b1', 'Build')], ['Stop', {}]])
  assert.deepEqual(changes[1], [])
  assert.deepEqual(told.runs, ['b1'])
  // Nothing changed, so there is nothing to write: what is told is given back as it was.
  assert.equal(changesOf('Stop', {}, told).told, told)
})

test('a permission prompt is a wait until the next call', () => {
  const { changes } = played([
    ['Notification', { notification_type: 'idle_prompt' }],
    ['Notification', { notification_type: 'permission_prompt' }],
    ['Notification', { notification_type: 'permission_prompt' }],
    ['PostToolUse', { tool_name: 'Bash', tool_input: {}, tool_response: {} }],
  ])
  assert.deepEqual(changes, [[], [{ op: 'wait' }], [], [{ op: 'resume' }]])
})

test('a session begins when it starts or is resumed, not when its context is compacted, and ends with it its runs', () => {
  const running: Told = { ...NOTHING_TOLD, runs: ['b1'], isPaused: true }
  for (const source of ['compact', 'clear', undefined]) assert.deepEqual(changesOf('SessionStart', { source }, running), { changes: [], told: running })
  for (const source of ['startup', 'resume']) assert.deepEqual(changesOf('SessionStart', { source }, running).changes, [{ op: 'begin' }])
  assert.deepEqual(changesOf('SessionEnd', {}, running), { changes: [{ op: 'end' }], told: NOTHING_TOLD })
})

test('a session taken up again starts its steps under way with its first sign of work', () => {
  const call: HookEventInput = { tool_name: 'Bash', tool_input: {}, tool_response: {} }
  const { changes, told } = played([
    ['PostToolUse', create('1', 'Build', 'Building')],
    ['PostToolUse', create('2', 'Test')],
    ['PostToolUse', update('1', { status: 'in_progress' })],
    ['Stop', {}],
    ['SessionEnd', {}],
    ['SessionStart', { source: 'resume' }],
    ['Notification', { notification_type: 'permission_prompt' }],
    ['PostToolUse', call],
    ['PostToolUse', call],
  ])
  assert.deepEqual(changes.slice(5), [[{ op: 'begin' }], [{ op: 'wait' }], [{ op: 'resume' }, { op: 'start', id: 't1', now: 'Building' }], []])
  assert.equal(told.isStopped, false)
})

test('only a begin with a step under way leaves steps to start again', () => {
  const doing: Told = { ...NOTHING_TOLD, steps: { t1: { state: 'doing' } } }
  assert.equal(changesOf('SessionStart', { source: 'resume' }, doing).told.isStopped, true)
  assert.equal(changesOf('SessionEnd', {}, doing).told.isStopped, false)
  assert.equal(changesOf('SessionStart', { source: 'resume' }, { ...NOTHING_TOLD, steps: { t1: { state: 'todo' } } }).told.isStopped, false)
  // A step with no line is started without one.
  assert.deepEqual(changesOf('UserPromptSubmit', { prompt: 'go on' }, { ...doing, isStopped: true }).changes, [{ op: 'start', id: 't1' }])
})

test('a run listed with a status that does not say it is over goes on', () => {
  const running: Told = { ...NOTHING_TOLD, runs: ['a9'] }
  for (const status of ['running', 'pending']) assert.deepEqual(changesOf('Stop', { background_tasks: [{ id: 'a9', status }] }, running).changes, [])
  for (const status of ['completed', 'failed', 'killed', 'stopped']) assert.deepEqual(changesOf('Stop', { background_tasks: [{ id: 'a9', status }] }, running).changes, [{ op: 'running', runs: [] }])
})

test('a plan that cannot name every step keeps those left to do, then the latest finished', () => {
  const steps = Object.fromEntries(Array.from({ length: 250 }, (_, n) => [`t${n}`, { state: n < 5 ? ('todo' as const) : ('done' as const) }]))
  const plan = planOf({ ...NOTHING_TOLD, steps })
  const ids = plan.op === 'plan' ? plan.steps.map((step) => step.id) : []
  assert.deepEqual(ids, Array.from({ length: 250 }, (_, n) => `t${n}`).filter((_, n) => n < 5 || n >= 55))
})

test('a new line alone says nothing until the step is started, and one that may not be carried says so', () => {
  const { changes } = played([
    ['PostToolUse', create('1', 'Build', 'Building')],
    ['PostToolUse', update('1', { activeForm: 'Building the node' })],
    ['PostToolUse', update('1', { status: 'in_progress' })],
    ['PostToolUse', update('1', { activeForm: 'Run a && b' })],
  ])
  assert.deepEqual(changes.slice(1), [[], [{ op: 'start', id: 't1', now: 'Building the node' }], [{ op: 'add', step: { id: 't1' }, isWithheld: true }]])
})

test('an update that names no status this knows, of a task never seen, keeps nothing', () => {
  const { changes, told } = played([['PostToolUse', update('9', { status: 'archived' })], ['PostToolUse', update('9', {})]])
  assert.deepEqual(changes, [[], []])
  assert.deepEqual(told.steps, {})
})

test('a run is named once, by an id a change may carry', () => {
  const { changes } = played([['PostToolUse', background('b1', 'Build')], ['PostToolUse', background('b1', 'Build')], ['PostToolUse', background('B 2', 'Build')]])
  assert.deepEqual(changes.slice(1), [[], []])
})

test('only a notice that is the prompt, of a run that is over, ends it', () => {
  const running: Told = { ...NOTHING_TOLD, runs: ['b1'] }
  const notice = (status: string): string => `<task-notification>\n<task-id>b1</task-id>\n<status>${status}</status>\n</task-notification>`
  for (const prompt of [`see this: ${notice('completed')}`, notice('running'), 7]) {
    assert.deepEqual(changesOf('UserPromptSubmit', { prompt }, running), { changes: [], told: running })
  }
  for (const status of ['completed', 'failed', 'killed', 'stopped']) assert.deepEqual(changesOf('UserPromptSubmit', { prompt: notice(status) }, running).changes, [{ op: 'ran', id: 'b1' }])
})

test('a hand-back ends a run only once its call is over, and a listed run that is over has ended', () => {
  const running: Told = { ...NOTHING_TOLD, runs: ['a9'] }
  assert.deepEqual(changesOf('PreToolUse', { tool_name: 'SubagentHandback', agent_id: 'a9' }, running).changes, [])
  assert.deepEqual(changesOf('Stop', { background_tasks: [{ id: 'a9', status: 'completed' }] }, running).changes, [{ op: 'running', runs: [] }])
})

test('a plan holds no more steps than the node reads, the latest named', () => {
  const steps = Object.fromEntries(Array.from({ length: MOST_PLAN_STEPS + 1 }, (_, n) => [`t${n}`, { state: 'todo' as const }]))
  const plan = planOf({ ...NOTHING_TOLD, steps })
  assert.equal(plan.op === 'plan' ? plan.steps.length : 0, MOST_PLAN_STEPS)
  assert.equal(plan.op === 'plan' ? plan.steps[0]?.id : '', 't1')
})

test('the whole list is sent again with where each step stands', () => {
  const { told } = played([
    ['PostToolUse', create('1', 'One')],
    ['PostToolUse', create('2', 'Run a && b')],
    ['PostToolUse', update('1', { status: 'completed' })],
  ])
  assert.deepEqual(planOf(told), { op: 'plan', steps: [{ id: 't1', state: 'done', title: 'One' }, { id: 't2', state: 'todo' }] })
})
