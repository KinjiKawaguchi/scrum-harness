import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { TimelineBatch } from '../src/agency-runtime/bindings/TimelineBatch.js'
import { agencyTimeline, outcomeOf } from '../src/adapters/agency/timeline.ts'
import type { TimelineOutcome } from '../src/ports/timeline.ts'
import { emptyQueue, MOST_PENDING, queued, queuePath, readQueue, updateQueue, type Queue } from '../src/timeline/queue.ts'
import { BATCH_CHANGES, drain } from '../src/timeline/send.ts'
import { NOTHING_TOLD, type Change, type Turned } from '../src/timeline/told.ts'

const NOW = new Date('2026-11-24T11:00:00Z')

const turned = (count: number): Turned => ({ changes: Array.from({ length: count }, (): Change => ({ op: 'wait' })), told: NOTHING_TOLD })

function folder(context: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'timeline-'))
  context.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A queue of `count` changes on disk, and a sender that answers each batch with the next of `outcomes`. */
function setUp(context: TestContext, count: number, outcomes: readonly TimelineOutcome[]): { path: string; sent: TimelineBatch[]; send: () => TimelineOutcome | null } {
  const path = queuePath(folder(context), 's1')
  updateQueue(path, () => queued(emptyQueue('builder'), turned(count), NOW))
  const sent: TimelineBatch[] = []
  const send = (): TimelineOutcome | null =>
    drain(path, 's1', (_name, batch) => {
      // A sender that does not stop fails the test rather than hang it.
      assert.ok(sent.length < 10, 'sent too often')
      sent.push(batch)
      return outcomes[sent.length - 1] ?? 'taken'
    })
  return { path, sent, send }
}

test('each change has a seq above the last, and never below the time', () => {
  const first = queued(emptyQueue('builder'), turned(2), NOW)
  const earlier = queued(first, turned(1), new Date(NOW.getTime() - 60_000))
  const later = queued(earlier, turned(1), new Date(NOW.getTime() + 60_000))
  assert.deepEqual(later.pending.map((change) => change.seq), [NOW.getTime(), NOW.getTime() + 1, NOW.getTime() + 2, NOW.getTime() + 60_000])
  assert.equal(later.pending[0]?.at, '2026-11-24T11:00:00.000Z')
})

test('past the most kept, the oldest go and the whole list is sent again', () => {
  const told = { ...NOTHING_TOLD, steps: { t1: { title: 'Build', state: 'doing' as const } } }
  const full = queued(emptyQueue('builder'), { ...turned(MOST_PENDING), told }, NOW)
  assert.equal(full.pending.length, MOST_PENDING)
  assert.equal(full.pending.at(-1)?.op, 'wait')
  const over = queued(full, { ...turned(1), told }, NOW)
  assert.equal(over.pending.length, MOST_PENDING)
  assert.deepEqual(over.pending.slice(-2).map((change) => change.op), ['plan', 'running'])
  assert.ok((over.pending.at(-2)?.seq ?? 0) > (over.pending.at(-3)?.seq ?? 0))
})

test('past the most kept, the runs that have not ended are named again, and no other goes on', () => {
  const told = { ...NOTHING_TOLD, runs: ['b1'] }
  const over = queued(emptyQueue('builder'), { ...turned(MOST_PENDING + 1), told }, NOW)
  assert.equal(over.pending.length, MOST_PENDING)
  assert.deepEqual(
    over.pending.slice(-3).map(({ seq: _seq, at: _at, ...change }) => change),
    [{ op: 'plan', steps: [] }, { op: 'run', id: 'b1' }, { op: 'running', runs: ['b1'] }],
  )
})

test('the queue is sent in batches until it is empty', (context) => {
  const { path, sent, send } = setUp(context, BATCH_CHANGES + 1, [])
  assert.equal(send(), null)
  assert.deepEqual(sent.map((batch) => [batch.session, batch.changes.length]), [['s1', BATCH_CHANGES], ['s1', 1]])
  assert.deepEqual(readQueue(path)?.pending, [])
})

test('what the node does not take for now stays and goes with the next', (context) => {
  for (const outcome of ['later', 'unsupported'] as const) {
    const { path, sent, send } = setUp(context, 2, [outcome])
    assert.equal(send(), outcome)
    assert.equal(sent.length, 1)
    assert.equal(readQueue(path)?.pending.length, 2)
    assert.equal(send(), null)
    assert.equal(sent[1]?.changes.length, 2)
  }
})

test('a batch the node will never read goes, and the ones after it are sent', (context) => {
  const { path, sent, send } = setUp(context, BATCH_CHANGES + 1, ['refused'])
  assert.equal(send(), null)
  assert.equal(sent.length, 2)
  assert.deepEqual(readQueue(path)?.pending, [])
})

test('a change added while a batch is out is not lost with it', (context) => {
  const path = queuePath(folder(context), 's1')
  updateQueue(path, () => queued(emptyQueue('builder'), turned(1), NOW))
  const counts: number[] = []
  drain(path, 's1', (_name, batch) => {
    assert.ok(counts.length < 10, 'sent too often')
    counts.push(batch.changes.length)
    if (counts.length === 1) updateQueue(path, (queue: Queue | null) => (queue === null ? null : queued(queue, turned(1), NOW)))
    return 'taken'
  })
  assert.deepEqual(counts, [1, 1])
  assert.deepEqual(readQueue(path)?.pending, [])
})

test('a session has one sender, and a queue that cannot be written stops it', (context) => {
  const busy = setUp(context, 1, [])
  // Another live process of this user holds the lock.
  writeFileSync(`${busy.path}.sending`, String(process.ppid))
  assert.equal(busy.send(), null)
  assert.equal(busy.sent.length, 0)
  const held = setUp(context, 1, [])
  writeFileSync(`${held.path}.lock`, String(process.ppid))
  assert.equal(held.send(), 'later')
  assert.equal(held.sent.length, 1)
})

test('how the program ends says what became of the batch', () => {
  const refusal = (status: number): string => `agency: the node did not take the changes (${status}): no`
  assert.equal(outcomeOf(0, ''), 'taken')
  assert.equal(outcomeOf(2, "error: unrecognized subcommand 'timeline'\n"), 'unsupported')
  for (const status of [400, 409]) assert.equal(outcomeOf(1, refusal(status)), 'refused')
  for (const status of [404, 429, 503]) assert.equal(outcomeOf(1, refusal(status)), 'later')
  assert.equal(outcomeOf(1, 'agency: cannot reach the node'), 'later')
  assert.equal(outcomeOf(1, "error: unrecognized subcommand 'timeline'"), 'later')
  assert.equal(outcomeOf(2, 'error: a value is required'), 'later')
  assert.equal(outcomeOf(null, ''), 'later')
  assert.equal(outcomeOf(null, refusal(400)), 'later')
})

test('a program named by a path that others can write is not run', (context) => {
  const program = join(folder(context), 'agency')
  writeFileSync(program, '#!/bin/sh\nexit 0\n')
  chmodSync(program, 0o777)
  const send = agencyTimeline({ command: program, org: 'acme', team: 'app' })
  assert.throws(() => send('builder', { session: 's1', changes: [] }), /can be written/)
  chmodSync(program, 0o755)
  assert.equal(send('builder', { session: 's1', changes: [] }), 'taken')
})

test('a program that cannot be run is for later', () => {
  const send = agencyTimeline({ command: 'no-such-agency-program', org: 'acme', team: 'app' })
  assert.equal(send('builder', { session: 's1', changes: [] }), 'later')
})
