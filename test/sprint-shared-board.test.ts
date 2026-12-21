import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { Config } from '../src/config.ts'
import { underBoardTold } from '../src/otherteams/board-told.ts'
import { makeFinding } from '../src/findings/types.ts'
import type { BoardSource } from '../src/ports/index.ts'
import { runCheckpoint } from '../src/sprint/checkpoint-run.ts'
import { loadRecords } from '../src/sprint/record.ts'
import { checkpointWrittenPath, writeOncePerBoard } from '../src/sprint/written-once.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, snapshot } from './helpers.ts'

const sprint = { checkpoints: ['08:00', '13:00', '21:00'], utcOffset: '+09:00', pointsField: 'Story points', overrunField: 'Overrun', pointBudgets: { '1': 1, '2': 1, '3': 2, '5': 3, '8': 5 } }
const config: Config = { ...base, sprint }
const jst = (text: string) => new Date(`${text}+09:00`)
let previous: string | undefined
let shared: string

beforeEach(() => {
  previous = process.env.SCRUM_SHARED_DIR
  shared = mkdtempSync(join(tmpdir(), 'scrum-sprint-shared-'))
  process.env.SCRUM_SHARED_DIR = shared
})
afterEach(() => {
  if (previous === undefined) delete process.env.SCRUM_SHARED_DIR
  else process.env.SCRUM_SHARED_DIR = previous
})

const over = (effort: number) => makeFinding({ rule: 'S-POINTS-OVER', subject: 'app#1', keySuffix: '1', severity: 'medium', message: `app#1 has taken ${effort} checkpoints against 3 points` })

describe('the sprint findings of teams that read one board copy', () => {
  it('are known by their key, so the second team does not tell what the first told, whatever effort it counted', () => {
    const path = join(shared, 'told.json')
    const now = new Date()
    underBoardTold(path, [over(4)], now, (_isToldByOthers, record) => record([over(4)]))
    underBoardTold(path, [over(5)], now, (isToldByOthers) => assert.equal(isToldByOthers(over(5)), true))
  })

  it('stay a team\'s own when the board is not shared', () => {
    underBoardTold(null, [over(4)], new Date(), (isToldByOthers) => assert.equal(isToldByOthers(over(4)), false))
  })

  it('are told again when a different overrun of the issue arises', () => {
    const path = join(shared, 'told.json')
    const now = new Date()
    underBoardTold(path, [over(4)], now, (_isToldByOthers, record) => record([over(4)]))
    const worse = makeFinding({ rule: 'S-POINTS-OVER', subject: 'app#1', keySuffix: '2', severity: 'medium', message: 'more' })
    underBoardTold(path, [worse], now, (isToldByOthers) => assert.equal(isToldByOthers(worse), false))
  })
})

describe('writeOncePerBoard', () => {
  it('writes for the first team of a checkpoint, skips the others of it, and writes again for the next checkpoint', () => {
    const path = join(shared, 'checkpoint-key.json')
    const writes: string[] = []
    const first = jst('2026-10-30T13:00:00')
    assert.equal(writeOncePerBoard(path, first, first, () => (writes.push('a'), true)), 'written')
    assert.equal(writeOncePerBoard(path, first, first, () => (writes.push('b'), true)), 'skipped')
    assert.equal(writeOncePerBoard(path, jst('2026-10-30T21:00:00'), first, () => (writes.push('c'), true)), 'written')
    assert.deepEqual(writes, ['a', 'c'])
  })

  it('claims nothing when the write failed in full, so that the next team tries again', () => {
    const path = join(shared, 'checkpoint-key.json')
    const at = jst('2026-10-30T13:00:00')
    assert.equal(writeOncePerBoard(path, at, at, () => false), 'failed')
    assert.equal(writeOncePerBoard(path, at, at, () => true), 'written')
    assert.equal(writeOncePerBoard(path, at, at, () => true), 'skipped')
  })

  it('has a board that is not shared say that its write failed', () => {
    const at = jst('2026-10-30T13:00:00')
    assert.equal(writeOncePerBoard(null, at, at, () => false), 'failed')
  })

  it('writes every time when the board is not shared', () => {
    const writes: string[] = []
    const at = jst('2026-10-30T13:00:00')
    writeOncePerBoard(null, at, at, () => (writes.push('a'), true))
    writeOncePerBoard(null, at, at, () => (writes.push('b'), true))
    assert.deepEqual(writes, ['a', 'b'])
  })

  it('does not write while another team holds the lock, and does not claim the checkpoint', () => {
    const path = join(shared, 'checkpoint-key.json')
    writeFileSync(`${path}.lock`, String(process.ppid))
    const at = jst('2026-10-30T13:00:00')
    assert.equal(writeOncePerBoard(path, at, at, () => (assert.fail('must not write'), true)), 'skipped')
  })

  it('names its file by the key of the shared board, and has none for a board that is not shared', () => {
    assert.equal(checkpointWrittenPath({ ...fakePorts().board, shared: { key: 'k1' } } as unknown as BoardSource, '/s'), '/s/checkpoint-k1.json')
    assert.equal(checkpointWrittenPath(fakePorts().board, '/s'), null)
    assert.equal(checkpointWrittenPath({ ...fakePorts().board, shared: { key: 'k1' } } as unknown as BoardSource, null), null)
  })
})

describe('the checkpoint of teams that read one board copy', () => {
  const doingSince = [{ at: jst('2026-10-29T09:00:00').toISOString(), status: 'In Progress' }]
  const board = { ...snapshot([issue(1, { status: 'In Progress', points: 3, statusEvents: doingSince, overrun: null })]), fetchedAt: jst('2026-10-30T13:01:00').toISOString() }

  /** A team of its own folder on the board copy `key`: its own record, and what it wrote to the board in `written`. */
  function team(name: string, key: string | null, written: string[], fails: { mode: 'none' | 'all' | 'throw' | 'some' } = { mode: 'none' }) {
    const dir = join(mkdtempSync(join(tmpdir(), 'scrum-cp-teams-')), name)
    mkdirSync(dir, { recursive: true })
    const p = paths(dir)
    saveSnapshot(p, board)
    const unused = fakePorts()
    const ports = { board: { ...unused.board, ...(key === null ? {} : { shared: { key } }) } as unknown as BoardSource, writer: { ...unused.writer, writeOverrun: (marks: readonly { label: string; value: number | null }[]) => {
      if (fails.mode === 'throw') throw new Error('board unreachable')
      if (fails.mode === 'all') return marks.map((mark) => mark.label)
      const failed = fails.mode === 'some' ? marks.slice(0, 1).map((mark) => mark.label) : []
      written.push(...marks.filter((mark) => !failed.includes(mark.label)).map((mark) => `${name} ${mark.label} ${mark.value}`))
      return failed
    } } }
    return { p, run: (at: string) => runCheckpoint(p, config, jst(at), ports) }
  }

  it('is recorded by each team, and its Overrun is written once', () => {
    const written: string[] = []
    const [a, b, c] = [team('epic-1', 'k', written), team('epic-2', 'k', written), team('epic-3', 'k', written)]
    a?.run('2026-10-30T13:05:00')
    b?.run('2026-10-30T13:06:00')
    c?.run('2026-10-30T13:07:00')
    assert.deepEqual(written, ['epic-1 app#1 2'])
    assert.deepEqual([a, b, c].map((one) => loadRecords(one!.p).length), [1, 1, 1])
  })

  it('is written by each team that does not share its board copy', () => {
    const written: string[] = []
    team('main', null, written).run('2026-10-30T13:05:00')
    team('other', null, written).run('2026-10-30T13:06:00')
    assert.deepEqual(written, ['main app#1 2', 'other app#1 2'])
  })

  it('is written again at the next checkpoint', () => {
    const written: string[] = []
    const a = team('epic-1', 'k', written)
    const b = team('epic-2', 'k', written)
    a.run('2026-10-30T13:05:00')
    b.run('2026-10-30T13:06:00')
    a.run('2026-10-30T21:05:00')
    b.run('2026-10-30T21:06:00')
    assert.equal(written.length, 2)
  })

  it('is not claimed when every write failed, whether the writer says so or throws, so that the next team writes it', () => {
    for (const mode of ['all', 'throw'] as const) {
      const written: string[] = []
      const fails = { mode }
      const a = team(`epic-1-${mode}`, `k-${mode}`, written, fails)
      const b = team(`epic-2-${mode}`, `k-${mode}`, written, fails)
      a.run('2026-10-30T13:05:00')
      assert.deepEqual(written, [], mode)
      fails.mode = 'none' as never
      b.run('2026-10-30T13:06:00')
      assert.deepEqual(written, [`epic-2-${mode} app#1 2`], mode)
      assert.deepEqual([a, b].map((one) => loadRecords(one.p).length), [1, 1], mode)
    }
  })

  it('is claimed when only some of the writes failed: the rest are written, and the others do not write again', () => {
    const written: string[] = []
    const fails = { mode: 'some' as const }
    const second = { ...board, items: [...board.items, issue(2, { status: 'In Progress', points: 3, statusEvents: doingSince, overrun: null })] }
    const a = team('epic-1', 'k-some', written, fails)
    saveSnapshot(a.p, second)
    const b = team('epic-2', 'k-some', written)
    saveSnapshot(b.p, second)
    a.run('2026-10-30T13:05:00')
    b.run('2026-10-30T13:06:00')
    assert.equal(written.length, 1)
    assert.match(written[0] ?? '', /^epic-1 /)
  })
})
