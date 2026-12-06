import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boardCommand } from '../src/board/board-command.ts'
import { loadSnapshot, saveSnapshot } from '../src/board/snapshot.ts'
import { takeItem, takeProblem } from '../src/board/take.ts'
import type { BoardItem } from '../src/board/types.ts'
import type { Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const config: Config = { ...base, wipLimit: 3 }
const withBlockedStatus: Config = { ...config, blockedStatus: 'Blocked' }
let p: Paths
let written: string[]

const ports = (canSetReason = true) => {
  const unused = fakePorts()
  return {
    ...unused,
    writer: {
      ...unused.writer,
      canSetReason,
      assign: (item: BoardItem, who: string) => void written.push(`assign ${item.number} ${who}`),
      setStatus: (item: BoardItem, status: string) => void written.push(`status ${item.number} ${status}`),
      setReason: (item: BoardItem, reason: string) => void written.push(`reason ${item.number} ${reason}`),
    },
  }
}
const itemOf = (number: number) => loadSnapshot(p)?.items.find((one) => one.number === number)

beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-take-reason-')))
  written = []
  saveSnapshot(p, snapshot([
    issue(1, { status: 'Next', reason: null }),
    issue(2, { status: 'Blocked', reason: null }),
    issue(3, { status: 'Next', reason: 'Needs decision' }),
    issue(4, { status: 'Next', reason: 'None' }),
    issue(5, { status: 'Backlog', reason: '' }),
  ]))
})

describe('taking an item that has no blocked reason', () => {
  it('writes the reason None first, then takes it, and the copy follows', () => {
    assert.equal(boardCommand(p, config, ports(), ['take', 'app#1'], { as: 'Alice' }), 'app#1: In Progress, assigned to Alice')
    assert.deepEqual(written, ['reason 1 None', 'assign 1 Alice', 'status 1 In Progress'])
    assert.deepEqual([itemOf(1)?.reason, itemOf(1)?.since, itemOf(1)?.status, itemOf(1)?.assignee], ['None', null, 'In Progress', 'Alice'])
    assert.equal(boardCommand(p, config, ports(), ['take', 'app#5'], { as: 'Alice' }), 'app#5: In Progress, assigned to Alice', 'an empty string is no reason either')
    assert.deepEqual(written.filter((line) => line.startsWith('reason')), ['reason 1 None', 'reason 5 None'])
  })

  it('writes no reason for an item that has one, None or a real one, which is still refused', () => {
    assert.equal(boardCommand(p, config, ports(), ['take', 'app#4'], { as: 'Alice' }), 'app#4: In Progress, assigned to Alice')
    assert.deepEqual(written, ['assign 4 Alice', 'status 4 In Progress'])
    written = []
    assert.match(boardCommand(p, config, ports(), ['take', 'app#3'], { as: 'Alice' }), /^not taken: app#3 is blocked \(Needs decision\)/)
    assert.deepEqual(written, [])
  })

  it('takes it whatever its Status when the board has no Status for blocked, and refuses one whose Status is the blocked one when it has', () => {
    assert.equal(boardCommand(p, config, ports(), ['take', 'app#2'], { as: 'Alice' }), 'app#2: In Progress, assigned to Alice')
    assert.deepEqual(written, ['reason 2 None', 'assign 2 Alice', 'status 2 In Progress'])
    written = []
    saveSnapshot(p, snapshot([issue(2, { status: 'Blocked', reason: null })]))
    assert.match(boardCommand(p, withBlockedStatus, ports(), ['take', 'app#2'], { as: 'Alice' }), /^not taken: app#2 is blocked \(no reason\)/)
    assert.deepEqual(written, [])
    assert.equal(itemOf(2)?.reason, null)
  })

  it('refuses it, and writes nothing, when the reason cannot be written', () => {
    assert.match(boardCommand(p, config, ports(false), ['take', 'app#1'], { as: 'Alice' }), /^not taken: this board cannot be written from here \(the item has no blocked reason/)
    assert.deepEqual(written, [])
    assert.equal(itemOf(1)?.status, 'Next')
  })

  it('property: it passes the rule exactly for a reason None, or an empty one unless the Status is the blocked one the board has', () => {
    for (const reason of ['None', null, '', 'Needs decision']) {
      for (const status of ['Backlog', 'Next', 'In Progress', 'Blocked']) {
        for (const blockedStatus of [undefined, 'Blocked']) {
          const configured: Config = blockedStatus === undefined ? config : withBlockedStatus
          const item = issue(9, { status, reason })
          const isEmpty = reason === null || reason === ''
          const expected = reason === 'None' || (isEmpty && status !== blockedStatus)
          assert.equal(takeProblem(snapshot([item]), item, 'Alice', configured) === null, expected, `${reason} ${status} ${blockedStatus}`)
        }
      }
    }
  })

  it('writes the reason only when it takes: one that is assigned to someone else is refused before any write', () => {
    const item = issue(6, { status: 'Next', reason: null, assignee: 'Bob' })
    const copy = snapshot([item])
    assert.match(takeItem({ p, config, writer: ports().writer, now: NOW }, copy, item, 'Alice') ?? '', /is assigned to Bob/)
    assert.deepEqual(written, [])
  })
})
