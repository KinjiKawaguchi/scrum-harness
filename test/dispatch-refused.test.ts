import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import { dispatchStep } from '../src/dispatch/run.ts'
import { paths, type Paths } from '../src/store.ts'
import { writeHeartbeat } from '../src/team/heartbeat.ts'
import { fakePorts } from './fake-ports.ts'
import { config, issue, NOW, snapshot } from './helpers.ts'

const enabled = { ...config, dispatch: { enabled: true, baseBranch: 'develop', skipLabels: [], utcOffset: '+09:00', notes: [] } }

describe('a hand-over that the board does not keep', () => {
  let p: Paths
  let assigned: string[]
  let reads: number

  /** The board holds the items as they are in the copy, whatever is written to it: the Assigned to field has no option for the member. */
  const ports = () => {
    const base = fakePorts()
    const items = [issue(11, { status: 'Next', title: 'First' }), issue(12, { status: 'Next', title: 'Second' })]
    return {
      ...base,
      board: { ...base.board, fetchSnapshot: () => { reads += 1; return snapshot(items) } },
      writer: { ...base.writer, assign: (item: BoardItem, who: string) => void assigned.push(`${item.number} ${who}`) },
    }
  }
  const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000)
  const errors = (): string => (existsSync(p.errors) ? readFileSync(p.errors, 'utf8') : '')

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-refused-')))
    writeHeartbeat(p, { sessionId: 'session-SWE1', name: 'SWE1', pid: null }, 'idle', new Date(NOW.getTime() - 20 * 60_000))
    saveSnapshot(p, snapshot([issue(11, { status: 'Next', title: 'First' }), issue(12, { status: 'Next', title: 'Second' })]))
    assigned = []
    reads = 0
  })

  it('hands nothing over, and says why in the log once, with the option to add', () => {
    assert.equal(dispatchStep(p, enabled, 'SWE1', NOW, ports()), null)
    assert.deepEqual(assigned, ['11 SWE1'])
    assert.match(errors(), /dispatch: app#11 was not handed to SWE1: .*Assigned to field probably has no option named SWE1/)
    assert.equal((errors().match(/was not handed to/g) ?? []).length, 1)
  })

  it('does not try the member again for a while, whatever items there are, and neither writes nor reads the board for it', () => {
    dispatchStep(p, enabled, 'SWE1', NOW, ports())
    const readsBefore = reads
    for (const minutes of [1, 2, 3, 4, 5, 30, 59]) assert.equal(dispatchStep(p, enabled, 'SWE1', at(minutes), ports()), null)
    assert.deepEqual(assigned, ['11 SWE1'])
    assert.equal(reads, readsBefore)
    assert.equal((errors().match(/was not handed to/g) ?? []).length, 1)
  })

  it('still nudges the member about their own item while no work is handed over', () => {
    dispatchStep(p, enabled, 'SWE1', NOW, ports())
    saveSnapshot(p, snapshot([issue(11, { status: 'In Progress', assignee: 'SWE1', title: 'First' })]))
    const nudge = dispatchStep(p, enabled, 'SWE1', at(2), ports())
    assert.equal(nudge?.record.kind, 'nudge')
    assert.deepEqual(assigned, ['11 SWE1'])
  })

  it('tries the member again when the hour is over', () => {
    dispatchStep(p, enabled, 'SWE1', NOW, ports())
    dispatchStep(p, enabled, 'SWE1', at(61), ports())
    assert.deepEqual(assigned, ['11 SWE1', '11 SWE1'])
  })

  it('holds the member back only: another member is handed work', () => {
    dispatchStep(p, enabled, 'SWE1', NOW, ports())
    writeHeartbeat(p, { sessionId: 'session-SWE2', name: 'SWE2', pid: null }, 'idle', new Date(NOW.getTime() - 20 * 60_000))
    dispatchStep(p, enabled, 'SWE2', at(1), ports())
    assert.deepEqual(assigned, ['11 SWE1', '11 SWE2'])
  })

  it('hands the item over when the board keeps the assignee', () => {
    const base = ports()
    const keeping = { ...base, board: { ...base.board, fetchSnapshot: () => snapshot([issue(11, { status: 'Next', title: 'First', assignee: 'SWE1' })]) } }
    assert.match(dispatchStep(p, enabled, 'SWE1', NOW, keeping)?.message ?? '', /app#11/)
    assert.equal(errors(), '')
  })
})
