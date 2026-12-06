import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { loadSnapshot, refreshSnapshot } from '../src/board/snapshot.ts'
import { readWholeCopy } from '../src/board/shared.ts'
import type { Snapshot } from '../src/board/types.ts'
import { takeCommand } from '../src/board/take-command.ts'
import { techleadAfterTool } from '../src/hooks/techlead.ts'
import type { HookDeps } from '../src/hooks/handlers.ts'
import type { BoardSource, WholeBoard } from '../src/ports/index.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config, issue, NOW, pr } from './helpers.ts'

const at = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1000)

/** A board source whose whole board is `items`, shared by the teams of the machine, and that counts how many times the tracker was read. */
function source(items: WholeBoard['items'], reads: { count: number }): BoardSource {
  return {
    fetchSnapshot: () => {
      throw new Error('the team read the board on its own')
    },
    statusEvents: () => new Map(),
    shared: {
      key: 'board-write',
      readWhole: () => (reads.count += 1, { items, openIssues: [] }),
      scope: (board, now): Snapshot => ({ fetchedAt: now.toISOString(), items: board.items, openIssues: [] }),
    },
  }
}

describe('a board write the harness saw', () => {
  let p: Paths
  let reads: { count: number }
  let board: BoardSource
  beforeEach(() => {
    process.env.SCRUM_SHARED_DIR = mkdtempSync(join(tmpdir(), 'scrum-shared-'))
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-write-')))
    reads = { count: 0 }
    asked.length = 0
    issues = tracker([])
    board = source([issue(3, { state: 'CLOSED', status: 'Backlog' }), issue(4, { status: 'Backlog' })], reads)
    refreshSnapshot(p, config, NOW, board)
  })

  /** What the tracker says of each issue now (open unless listed), and the reads it was asked for. */
  const asked: string[] = []
  const tracker = (closed: readonly number[], failing: readonly number[] = []): NonNullable<HookDeps['ports']['issues']> => ({
    ...fakePorts().issues,
    read: (repo, number) => {
      asked.push(`${repo}#${number}`)
      if (failing.includes(number)) throw new Error('rate limited')
      return { isOpen: !closed.includes(number), body: '' }
    },
  })
  let issues = tracker([])
  const hookDeps = (): HookDeps => ({
    p,
    config,
    now: at(30),
    identity: { sessionId: 'sid', name: 'TechLead', pid: null },
    ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions, board, issues },
    spawnRefresh: () => undefined,
    spawnCheckpoint: () => undefined,
    spawnMoveRefused: () => undefined,
  })
  const statusOf = (snapshot: Snapshot | null, number: number): string | null | undefined => snapshot?.items.find((item) => item.number === number)?.status

  it('stays in the board copy through the next refresh, which takes the shared copy that is still fresh', () => {
    techleadAfterTool(hookDeps(), { tool: 'Bash', input: { command: 'set-status 3 Done' } })
    assert.equal(statusOf(loadSnapshot(p), 3), 'Done')
    refreshSnapshot(p, config, at(60), board)
    assert.equal(reads.count, 1, 'the refresh took the shared copy and did not read the tracker')
    assert.equal(statusOf(loadSnapshot(p), 3), 'Done')
  })

  it('is written to the shared copy for the item written only, with the time it was read left as it was', () => {
    techleadAfterTool(hookDeps(), { tool: 'Bash', input: { command: 'set-status 3 Done' } })
    const copy = readWholeCopy(board)
    assert.equal(copy?.board.items.find((item) => item.number === 3)?.status, 'Done')
    assert.equal(copy?.board.items.find((item) => item.number === 4)?.status, 'Backlog')
    assert.equal(copy?.board.items.length, 2, 'an item the copy does not have is not added')
    assert.equal(copy?.fetchedAt, NOW.toISOString())
  })

  it('does nothing to the shared copy for a command that is not a board write, and never reads the tracker', () => {
    techleadAfterTool(hookDeps(), { tool: 'Bash', input: { command: 'ls' } })
    assert.equal(readWholeCopy(board)?.board.items.find((item) => item.number === 3)?.status, 'Backlog')
    assert.equal(reads.count, 1)
  })

  const stateOf = (snapshot: Snapshot | null, number: number) => snapshot?.items.find((item) => item.number === number)?.state
  const injected = (command: string): string => techleadAfterTool(hookDeps(), { tool: 'Bash', input: { command } })

  it('says no open-but-Done for an issue that was closed after the copy was read, and keeps its state in both copies', () => {
    issues = tracker([4])
    const text = injected('set-status 4 Done')
    assert.doesNotMatch(text, /is open but Done/)
    assert.deepEqual(asked, ['example-org/app#4'])
    assert.equal(stateOf(loadSnapshot(p), 4), 'CLOSED')
    assert.equal(readWholeCopy(board)?.board.items.find((item) => item.number === 4)?.state, 'CLOSED')
    refreshSnapshot(p, config, at(60), board)
    assert.equal(stateOf(loadSnapshot(p), 4), 'CLOSED')
    assert.equal(reads.count, 1)
  })

  it('still says open-but-Done for an issue that is open on the tracker too', () => {
    assert.match(injected('set-status 4 Done'), /is open but Done/)
    assert.equal(stateOf(loadSnapshot(p), 4), 'OPEN')
  })

  it('says no closed-but-not-Done for a closed issue that was reopened and set back to Backlog', () => {
    const text = injected('set-status 3 Backlog')
    assert.doesNotMatch(text, /is closed but its Status/)
    assert.deepEqual(asked, ['example-org/app#3'])
    assert.equal(stateOf(loadSnapshot(p), 3), 'OPEN')
  })

  it('still says closed-but-not-Done for an issue that is closed on the tracker too', () => {
    issues = tracker([3])
    assert.match(injected('set-status 3 In\\ Progress'), /is closed but its Status/)
  })

  it('asks for the state of an item the copy does not have yet (added to the board after the copy was read), so Done on a closed one makes no open-but-Done', () => {
    issues = tracker([6])
    const text = injected('gh issue close 6 --repo example-org/app; set-status 6 Done')
    assert.doesNotMatch(text, /is open but Done/)
    assert.deepEqual(asked, ['example-org/app#6'])
    assert.equal(stateOf(loadSnapshot(p), 6), 'CLOSED')
    assert.equal(statusOf(loadSnapshot(p), 6), 'Done')
  })

  it('leaves an item the copy does not have yet open when the tracker says it is open', () => {
    injected('set-status 7 Next')
    assert.deepEqual(asked, ['example-org/app#7'])
    assert.equal(stateOf(loadSnapshot(p), 7), 'OPEN')
  })

  it('asks once for an item named twice, and not at all for an item numbered 0', () => {
    injected('set-status 8 Done; set-status 8 Next')
    assert.deepEqual(asked, ['example-org/app#8'])
    asked.length = 0
    injected('set-status 0 Done')
    assert.deepEqual(asked, [])
  })

  it('asks the tracker for nothing when the copy already agrees: closed and set Done, open and set to another Status', () => {
    injected('set-status 3 Done')
    injected('set-status 4 Next')
    assert.deepEqual(asked, [])
  })

  it('asks for at most five items of a bulk write, and a read that fails leaves that item as the copy says and is logged, without stopping the hook', () => {
    const many = Array.from({ length: 7 }, (_, i) => issue(10 + i, { status: 'Backlog' }))
    board = source([...many, issue(3, { state: 'CLOSED', status: 'Backlog' })], reads)
    refreshSnapshot(p, config, at(1), { ...board, shared: { ...(board.shared as NonNullable<BoardSource['shared']>), key: 'board-bulk' } })
    issues = tracker([], [10])
    injected('bulk-status Done app#10 app#11 app#12 app#13 app#14 app#15 app#16')
    assert.equal(asked.length, 5)
    assert.equal(stateOf(loadSnapshot(p), 10), 'OPEN')
    assert.equal(loadSnapshot(p)?.items.find((item) => item.number === 10)?.status, 'Done')
    assert.match(readFileSync(p.errors, 'utf8'), /state of app#10/)
  })

  it('asks nothing for a pull request, which has no Status to be wrong about', () => {
    issues = tracker([])
    const withPr = source([pr(20, { state: 'OPEN' })], reads)
    refreshSnapshot(p, config, at(1), { ...withPr, shared: { ...(withPr.shared as NonNullable<BoardSource['shared']>), key: 'board-pr' } })
    assert.equal(loadSnapshot(p)?.items.some((item) => item.number === 20 && item.kind === 'pr'), true)
    injected('set-status 20 Done')
    assert.deepEqual(asked, [])
  })

  it('is kept in the shared copy by the board take command and by the one that gives the item back, as by the hook', () => {
    const base = fakePorts({ board })
    const ports = { ...base, writer: { ...base.writer, canAssign: true, canSetReason: true, assign: () => undefined, setStatus: () => undefined, setReason: () => undefined } }
    const shared = () => readWholeCopy(board)?.board.items.find((item) => item.number === 4)
    assert.match(takeCommand(p, config, ports, ['take', 'app#4'], { as: 'Alice' }, at(30)), /^app#4: In Progress, assigned to Alice$/)
    assert.deepEqual([shared()?.status, shared()?.assignee], ['In Progress', 'Alice'])
    takeCommand(p, config, ports, ['release', 'app#4'], { as: 'Alice' }, at(31))
    assert.deepEqual([shared()?.status, shared()?.assignee], ['Next', null])
  })

  it('reaches the shared copy for a closed issue and a merged pull request as well', () => {
    techleadAfterTool(hookDeps(), { tool: 'Bash', input: { command: 'gh issue close 4' } })
    assert.equal(readWholeCopy(board)?.board.items.find((item) => item.number === 4)?.state, 'CLOSED')
  })
})
