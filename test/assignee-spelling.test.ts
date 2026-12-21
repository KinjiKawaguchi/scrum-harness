import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintBoard } from '../src/board/rules.ts'
import { saveSnapshot, loadSnapshot } from '../src/board/snapshot.ts'
import { releaseItem, takeItem, takeProblem } from '../src/board/take.ts'
import type { BoardItem } from '../src/board/types.ts'
import { lintDoingUntouched } from '../src/board/untouched.ts'
import type { Config } from '../src/config.ts'
import { chooseNext, ownDoingIssue } from '../src/dispatch/choose.ts'
import { paths } from '../src/store.ts'
import { lintTeam } from '../src/team/rules.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const config: Config = { ...base, wipLimit: 3, scripts: { ...base.scripts, clearValue: 'None' } }
const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString()

describe('an assignee the board spells in another case is the same person', () => {
  const written: string[] = []
  const writer = () => {
    const unused = fakePorts()
    return { ...unused.writer, assign: (item: BoardItem, who: string) => void written.push(`assign ${item.number} ${who}`), setStatus: (item: BoardItem, status: string) => void written.push(`status ${item.number} ${status}`), canSetStatus: true }
  }
  const state = (items: readonly BoardItem[]) => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-spelling-')))
    saveSnapshot(p, snapshot(items))
    return { p, copy: loadSnapshot(p) ?? snapshot([]) }
  }

  it('lets the member take and give back an item the board shows under that spelling, and writes no new assignee for it', () => {
    const { p, copy } = state([issue(1, { status: 'Next', assignee: 'alice' }), issue(2, { status: 'In Progress', assignee: 'alice' })])
    const one = copy.items[0] as BoardItem
    assert.equal(takeProblem(copy, one, 'Alice', config), null)
    assert.equal(takeItem({ p, config, writer: writer(), now: NOW }, copy, one, 'Alice'), null)
    assert.deepEqual(written.splice(0), ['status 1 In Progress'])
    assert.equal(releaseItem({ p, config, writer: writer(), now: NOW }, copy, copy.items[1] as BoardItem, 'Alice'), null)
    assert.deepEqual(written.splice(0), ['assign 2 None', 'status 2 Next'])
  })

  it('still refuses an item of another person, in any spelling', () => {
    const { p, copy } = state([issue(1, { status: 'Next', assignee: 'bob' }), issue(2, { status: 'In Progress', assignee: 'BOB' })])
    assert.match(takeProblem(copy, copy.items[0] as BoardItem, 'Alice', config) ?? '', /is assigned to bob/)
    assert.match(releaseItem({ p, config, writer: writer(), now: NOW }, copy, copy.items[1] as BoardItem, 'Alice') ?? '', /is assigned to BOB, and only they can give it back/)
    assert.deepEqual(written.splice(0), [])
  })

  it('counts the member\'s work, so a member that holds an item under that spelling is not idle or untracked', () => {
    const board = snapshot([issue(1, { status: 'In Progress', assignee: 'swe1' })])
    const idle = lintTeam([{ name: 'SWE1', state: 'idle', since: hoursAgo(1) }], board, config, NOW)
    assert.match(idle.find((one) => one.rule === 'T-IDLE')?.message ?? '', /app#1/)
    const busy = lintTeam([{ name: 'SWE1', state: 'busy', since: hoursAgo(5) }], board, config, NOW)
    assert.equal(busy.some((one) => one.rule === 'T-BUSY-UNTRACKED'), false)
    assert.equal(lintTeam([{ name: 'SWE1', state: 'busy', since: hoursAgo(5) }], snapshot([issue(1, { status: 'In Progress', assignee: 'swe2' })]), config, NOW).some((one) => one.rule === 'T-BUSY-UNTRACKED'), true)
  })

  it('hands the member its own Next issue and nudges it for its own In Progress issue', () => {
    const board = snapshot([issue(1, { status: 'Next', assignee: 'swe1' }), issue(2, { status: 'Next' })])
    const chosen = chooseNext(board, 'SWE1', config)
    assert.equal(chosen.kind === 'chosen' ? chosen.item.number : null, 1)
    assert.equal(ownDoingIssue(snapshot([issue(3, { status: 'In Progress', assignee: 'swe1' })]), 'SWE1', config)?.number, 3)
    assert.equal(ownDoingIssue(snapshot([issue(3, { status: 'In Progress', assignee: 'swe2' })]), 'SWE1', config), null)
  })

  it('leaves the ticket agent out of the counts whatever its spelling', () => {
    const agent = { ...config, members: [...config.members, 'AppWorker'], launch: { ticket: { agent: 'AppWorker' } } } as unknown as Config
    const items = [issue(1, { status: 'In Progress', assignee: 'appworker', updatedAt: hoursAgo(9) }), issue(2, { status: 'In Progress', assignee: 'APPWORKER', updatedAt: hoursAgo(9) })]
    assert.deepEqual(lintBoard(snapshot(items), agent, NOW).filter((one) => one.rule === 'B-DOING-MANY'), [])
    assert.deepEqual(lintDoingUntouched(snapshot(items), [], agent, NOW), [])
  })
})
