import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { githubBoardWriter } from '../src/adapters/github/board-writer.ts'
import { boardCommand } from '../src/board/board-command.ts'
import { loadSnapshot, saveSnapshot } from '../src/board/snapshot.ts'
import { releaseItem, takeItem, takeProblem } from '../src/board/take.ts'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, pr, snapshot } from './helpers.ts'

const config: Config = { ...base, wipLimit: 3, scripts: { ...base.scripts, clearValue: 'None' } }
let p: Paths
let written: string[]

const ports = (failOn?: string) => {
  const unused = fakePorts()
  return {
    ...unused,
    writer: {
      ...unused.writer,
      assign: (item: BoardItem, who: string) => {
        if (failOn === 'assign') throw new Error('gh failed')
        written.push(`assign ${item.number} ${who}`)
      },
      setStatus: (item: BoardItem, status: string) => void written.push(`status ${item.number} ${status}`),
    },
  }
}
const run = (words: string[], flags: Record<string, string | true> = { as: 'Alice' }, on = ports()) => boardCommand(p, config, on, words, flags)
const itemOf = (number: number) => loadSnapshot(p)?.items.find((one) => one.number === number)

beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-board-take-')))
  written = []
  saveSnapshot(p, snapshot([
    issue(1, { status: 'Next' }),
    issue(2, { status: 'Next', assignee: 'Bob' }),
    issue(3, { status: 'In Progress', assignee: 'Alice' }),
    issue(4, { status: 'Next', reason: 'Needs decision' }),
    issue(5, { status: 'In Progress', assignee: 'Bob' }),
    issue(6, { status: 'Next', state: 'CLOSED' }),
    pr(7),
    issue(8, { status: 'Next', assignee: 'Alice' }),
  ]))
})

describe('who may take an item: the one rule', () => {
  const problemFor = (number: number, member = 'Alice') => takeProblem(loadSnapshot(p) ?? snapshot([]), itemOf(number) as BoardItem, member, config)

  it('lets a member take an item nobody has, or one that is already theirs', () => {
    assert.equal(problemFor(1), null)
    assert.equal(problemFor(8), null)
    assert.equal(problemFor(3), null)
  })

  it('refuses an item that is assigned to someone else, blocked, a pull request, or not open', () => {
    assert.match(problemFor(2) ?? '', /is assigned to Bob/)
    assert.equal(problemFor(2, 'Bob'), null)
    assert.match(problemFor(4) ?? '', /is blocked \(Needs decision\)/)
    assert.match(problemFor(7) ?? '', /is a pull request/)
    assert.match(problemFor(6) ?? '', /is not an open issue/)
  })

  it('keeps the In Progress limit, but lets a member keep an item that is already In Progress', () => {
    assert.equal(problemFor(1), null)
    const limited = { ...config, wipLimit: 2 } as Config
    const now = loadSnapshot(p) as NonNullable<ReturnType<typeof loadSnapshot>>
    assert.match(takeProblem(now, itemOf(1) as BoardItem, 'Alice', limited) ?? '', /2 items are In Progress, at the limit of 2/)
    assert.equal(takeProblem(now, itemOf(3) as BoardItem, 'Alice', limited), null)
  })
})

describe('scrum board take', () => {
  it('writes the assignee and Status, and the board copy follows', () => {
    assert.equal(run(['take', '1']), 'app#1: In Progress, assigned to Alice')
    assert.deepEqual(written, ['assign 1 Alice', 'status 1 In Progress'])
    assert.deepEqual([itemOf(1)?.assignee, itemOf(1)?.status], ['Alice', 'In Progress'])
  })

  it('writes only what is missing for an item that is the member\'s already', () => {
    run(['take', '8'])
    assert.deepEqual(written, ['status 8 In Progress'])
  })

  it('refuses, and writes nothing, for each case the rule refuses', () => {
    for (const number of [2, 4, 6, 7]) assert.match(run(['take', String(number)]), /^not taken: /, String(number))
    assert.deepEqual(written, [])
  })

  it('names the member by SCRUM_NAME when --as is not given, and asks for a name when there is none', () => {
    const before = process.env.SCRUM_NAME
    try {
      delete process.env.SCRUM_NAME
      assert.match(run(['take', '1'], {}), /say who you are/)
      process.env.SCRUM_NAME = 'Carol'
      run(['take', '1'], {})
      assert.deepEqual(written, ['assign 1 Carol', 'status 1 In Progress'])
    } finally {
      if (before === undefined) delete process.env.SCRUM_NAME
      else process.env.SCRUM_NAME = before
    }
  })

  it('says so for an item that is not in the board copy, a number that is not one, and a write that fails', () => {
    assert.match(run(['take', '99']), /is not in this team's part of the board copy/)
    assert.match(run(['take', 'x']), /pass an issue as <number>/)
    assert.match(run(['take', '1'], { as: 'Alice' }, ports('assign')), /^could not write app#1: gh failed/)
    assert.equal(itemOf(1)?.assignee, null)
  })
})

describe('scrum board release', () => {
  it('gives the member\'s item back: Next, and the assignee cleared', () => {
    assert.match(run(['release', '3']), /given back \(Next, no assignee\)/)
    assert.deepEqual(written, ['assign 3 None', 'status 3 Next'])
    assert.deepEqual([itemOf(3)?.assignee, itemOf(3)?.status], [null, 'Next'])
  })

  it('refuses an item that is another\'s or nobody\'s, and cannot clear an assignee the board has no word for', () => {
    assert.match(run(['release', '2']), /is assigned to Bob, and only they can give it back/)
    assert.match(run(['release', '1']), /is not assigned to anyone/)
    assert.deepEqual(written, [])
    const { clearValue: _cleared, ...withoutClear } = base.scripts
    const noClear = { ...config, scripts: withoutClear } as Config
    assert.match(releaseItem({ p, config: noClear, writer: ports().writer, now: NOW }, loadSnapshot(p)!, itemOf(3) as BoardItem, 'Alice') ?? '', /scripts.clearValue are needed/)
  })

  it('leaves the Status of an item that is not In Progress alone', () => {
    run(['release', '8'])
    assert.deepEqual(written, ['assign 8 None'])
  })
})

describe('the writes of taking an item', () => {
  it('are one function for the command and for dispatch: it throws what the writer throws', () => {
    assert.throws(() => takeItem({ p, config, writer: ports('assign').writer, now: NOW }, loadSnapshot(p)!, itemOf(1) as BoardItem, 'Alice'), /gh failed/)
  })
})

describe('a team whose configuration still names the script setTanto', () => {
  it('takes and releases through it: it is read as setAssignee, so the board can be written', () => {
    const { assignee: _field, ...fields } = base.fields
    const { setAssignee: _script, ...scripts } = base.scripts
    const old = parseConfig({ ...JSON.parse(JSON.stringify(base)), wipLimit: 3, fields: { ...fields, tanto: 'Assigned to' }, scripts: { ...scripts, setStatus: 'set-status', setTanto: 'set-assignee', clearValue: 'None' } }) as Config
    const calls: string[] = []
    const writer = githubBoardWriter(old, (script, args) => void calls.push(`${script} ${args.join(' ')}`), () => '')
    assert.equal(writer.canAssign, true)
    const on = { ...fakePorts(), writer }
    assert.equal(boardCommand(p, old, on, ['take', '1'], { as: 'Alice' }), 'app#1: In Progress, assigned to Alice')
    assert.equal(boardCommand(p, old, on, ['release', '3'], { as: 'Alice' }), 'app#3: given back (Next, no assignee)')
    assert.deepEqual(calls, ['set-assignee 1 Alice', 'set-status 1 In Progress', 'set-assignee 3 None', 'set-status 3 Next'])
  })
})
