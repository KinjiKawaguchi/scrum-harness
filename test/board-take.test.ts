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
      canSetStatus: true,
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
    assert.equal(run(['take', 'app#1']), 'app#1: In Progress, assigned to Alice')
    assert.deepEqual(written, ['assign 1 Alice', 'status 1 In Progress'])
    assert.deepEqual([itemOf(1)?.assignee, itemOf(1)?.status], ['Alice', 'In Progress'])
  })

  it('writes only what is missing for an item that is the member\'s already', () => {
    run(['take', 'app#8'])
    assert.deepEqual(written, ['status 8 In Progress'])
  })

  it('refuses, and writes nothing, for each case the rule refuses', () => {
    for (const number of [2, 4, 6, 7]) assert.match(run(['take', `app#${number}`]), /^not taken: /, String(number))
    assert.deepEqual(written, [])
  })

  it('names the member by SCRUM_NAME when --as is not given, and asks for a name when there is none', () => {
    const before = process.env.SCRUM_NAME
    try {
      delete process.env.SCRUM_NAME
      assert.match(run(['take', 'app#1'], {}), /say who you are/)
      process.env.SCRUM_NAME = 'Carol'
      run(['take', 'app#1'], {})
      assert.deepEqual(written, ['assign 1 Carol', 'status 1 In Progress'])
    } finally {
      if (before === undefined) delete process.env.SCRUM_NAME
      else process.env.SCRUM_NAME = before
    }
  })

  it('says so for an item that is not in the board copy, a number that is not one, and a write that fails', () => {
    assert.match(run(['take', 'app#99']), /is not in this team's part of the board copy/)
    assert.match(run(['take', 'x']), /pass an issue as <number>/)
    assert.match(run(['take', 'app#1'], { as: 'Alice' }, ports('assign')), /^could not write app#1: gh failed/)
    assert.equal(itemOf(1)?.assignee, null)
  })
})

describe('scrum board release', () => {
  it('gives the member\'s item back: Next, and the assignee cleared', () => {
    assert.match(run(['release', 'app#3']), /given back \(Next, no assignee\)/)
    assert.deepEqual(written, ['assign 3 None', 'status 3 Next'])
    assert.deepEqual([itemOf(3)?.assignee, itemOf(3)?.status], [null, 'Next'])
  })

  it('refuses an item that is another\'s or nobody\'s, and cannot clear an assignee the board has no word for', () => {
    assert.match(run(['release', 'app#2']), /is assigned to Bob, and only they can give it back/)
    assert.match(run(['release', 'app#1']), /is not assigned to anyone/)
    assert.deepEqual(written, [])
    const { clearValue: _cleared, ...withoutClear } = base.scripts
    const noClear = { ...config, scripts: withoutClear } as Config
    assert.match(releaseItem({ p, config: noClear, writer: ports().writer, now: NOW }, loadSnapshot(p)!, itemOf(3) as BoardItem, 'Alice') ?? '', /scripts.clearValue are needed/)
  })

  it('says what is missing when the Assigned to field has no option for scripts.clearValue: the assignee and Status stay as they were', () => {
    const refusing = ports()
    const failing = { ...refusing, writer: { ...refusing.writer, assign: () => { throw new Error('Command failed: board_tanto.sh app#3 None: no such option: None') } } }
    const result = run(['release', 'app#3'], { as: 'Alice' }, failing)
    assert.match(result, /^could not write app#3: the assignee was not cleared: scripts\.clearValue is "None", and the Assigned to field needs an option of that name for the script to write \(.*no such option: None\)/)
    assert.deepEqual([itemOf(3)?.assignee, itemOf(3)?.status], ['Alice', 'In Progress'])
    assert.deepEqual(written, [])
  })

  it('leaves the Status of an item that is not In Progress alone', () => {
    run(['release', 'app#8'])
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
    assert.equal(boardCommand(p, old, on, ['take', 'app#1'], { as: 'Alice' }), 'app#1: In Progress, assigned to Alice')
    assert.equal(boardCommand(p, old, on, ['release', 'app#3'], { as: 'Alice' }), 'app#3: given back (Next, no assignee)')
    assert.deepEqual(calls, ['set-assignee 1 Alice', 'set-status 1 In Progress', 'set-assignee 3 None', 'set-status 3 Next'])
  })
})

describe('scrum board take for an issue the board copy does not hold', () => {
  const withAdd = (answer: ReturnType<NonNullable<ReturnType<typeof ports>['writer']['addNewToBoard']>> | Error) => {
    const asked: string[] = []
    const base_ = ports()
    return {
      asked,
      on: { ...base_, writer: { ...base_.writer, addNewToBoard: (repo: string, number: number) => { asked.push(`${repo}#${number}`); if (answer instanceof Error) throw answer; return answer } } },
    }
  }

  it('adds an open issue that is on no board, puts only its row into the copy, and takes it', () => {
    const { asked, on } = withAdd({ itemId: 'PVTI_new', title: 'New work', author: 'alice' })
    assert.equal(run(['take', 'app#9'], { as: 'Alice' }, on), 'app#9: In Progress, assigned to Alice')
    assert.deepEqual(asked, ['example-org/app#9'])
    assert.deepEqual(written, ['assign 9 Alice', 'status 9 In Progress'])
    const copy = loadSnapshot(p)
    assert.equal(copy?.items.length, 9)
    assert.deepEqual(copy?.items.slice(0, 8).map((one) => one.number), [1, 2, 3, 4, 5, 6, 7, 8])
    assert.deepEqual([itemOf(9)?.title, itemOf(9)?.assignee, itemOf(9)?.status], ['New work', 'Alice', 'In Progress'])
  })

  it('does not add what the copy holds already, and says the issue is on the board when the board says so', () => {
    const held = withAdd({ itemId: 'x', title: 't', author: null })
    run(['take', 'app#1'], { as: 'Alice' }, held.on)
    assert.deepEqual(held.asked, [])
    const other = withAdd({ onBoard: { team: null } })
    assert.match(run(['take', 'app#9'], { as: 'Alice' }, other.on), /^not taken: app#9 is on the board already, but not in this team's part of the copy/)
    assert.equal(itemOf(9), undefined)
    assert.deepEqual(written.filter((line) => line.includes(' 9 ')), [])
  })

  it('takes an issue that was on the board with no team value: the copy gets its row with what the board held, this team\'s value, and it is taken', () => {
    const { asked, on } = withAdd({ itemId: 'PVTI_old', title: 'Old work', author: 'alice', existing: { status: 'Next', reason: 'None', assignee: null } })
    assert.equal(run(['take', 'app#9'], { as: 'Alice' }, on), 'app#9: In Progress, assigned to Alice')
    assert.deepEqual(asked, ['example-org/app#9'])
    assert.deepEqual(written, ['assign 9 Alice', 'status 9 In Progress'])
    assert.deepEqual([itemOf(9)?.title, itemOf(9)?.assignee, itemOf(9)?.status, itemOf(9)?.team], ['Old work', 'Alice', 'In Progress', config.team?.value])
  })

  it('writes no Status for such an issue that is In Progress on the board already, only the assignee', () => {
    const { on } = withAdd({ itemId: 'PVTI_doing', title: 'Under way', author: null, existing: { status: 'In Progress', reason: 'None', assignee: null } })
    assert.equal(run(['take', 'app#9'], { as: 'Alice' }, on), 'app#9: In Progress, assigned to Alice')
    assert.deepEqual(written, ['assign 9 Alice'])
  })

  it('still refuses what the board held of such an issue: assigned to someone else, blocked, or the limit', () => {
    const assigned = withAdd({ itemId: 'x', title: 't', author: null, existing: { status: 'Next', reason: 'None', assignee: 'Bob' } })
    assert.match(run(['take', 'app#9'], { as: 'Alice' }, assigned.on), /^not taken: app#9 is assigned to Bob/)
    // Each add puts its row into the copy, so each refusal is for an issue of its own.
    const blocked = withAdd({ itemId: 'x', title: 't', author: null, existing: { status: 'Next', reason: 'Waiting', assignee: null } })
    assert.match(run(['take', 'app#10'], { as: 'Alice' }, blocked.on), /^not taken: app#10 is blocked \(Waiting\)/)
    assert.deepEqual(written, [])
  })

  it('does not take an issue that has another team\'s value or this team\'s (the board says it is there already)', () => {
    for (const team of ['another', config.team?.value ?? 'this']) assert.match(run(['take', 'app#9'], { as: 'Alice' }, withAdd({ onBoard: { team } }).on), /^not taken: app#9 is on the board already/)
    assert.deepEqual(written, [])
    assert.equal(itemOf(9), undefined)
  })

  it('names the team value of an issue that is another team\'s, and how to hand it over; and says to refresh only for one that this team\'s copy may lack', () => {
    const teamed = { ...config, team: { field: 'Team', value: 'Requests screens' } } as Config
    const take = (team: string | null) => boardCommand(p, teamed, withAdd({ onBoard: { team } }).on, ['take', 'app#9'], { as: 'Alice' })
    const another = take('Platforms')
    assert.match(another, /^not taken: app#9 is on the board already, but not in this team's part of the copy: its Team is "Platforms", not this team's \("Requests screens"\)/)
    assert.match(another, /a refresh does not change that/)
    assert.ok(another.includes('board move app#9 --team "Requests screens"'), another)
    assert.equal(another.includes('run '), false, another)
    for (const team of [null, 'Requests screens']) assert.match(take(team), /\(added since the last read\): run .* refresh$/)
    assert.equal(itemOf(9), undefined)
  })

  it('says so for an issue that is not open, a board that cannot add, and an add that fails', () => {
    assert.match(run(['take', 'app#9'], { as: 'Alice' }, withAdd('not-open').on), /not taken: app#9 is not an open issue/)
    assert.match(run(['take', 'app#9'], { as: 'Alice' }, withAdd('not-issue').on), /not taken: app#9 is a pull request, not an issue/)
    assert.equal(itemOf(9), undefined)
    assert.match(run(['take', 'app#9'], { as: 'Alice' }), /is not in this team's part of the board copy/)
    assert.match(run(['take', 'app#9'], { as: 'Alice' }, withAdd(new Error('gh failed')).on), /^could not add app#9 to the board: gh failed/)
    assert.equal(itemOf(9), undefined)
  })

  it('does not add an issue for a release, and keeps the In Progress limit for the added row', () => {
    const release = withAdd({ itemId: 'x', title: 't', author: null })
    assert.match(run(['release', 'app#9'], { as: 'Alice' }, release.on), /is not in this team's part/)
    assert.deepEqual(release.asked, [])
    const full = { ...config, wipLimit: 2 } as Config
    const limited = withAdd({ itemId: 'x', title: 't', author: null })
    assert.match(boardCommand(p, full, limited.on, ['take', 'app#9'], { as: 'Alice' }), /^not taken: 2 items are In Progress, at the limit of 2/)
    assert.deepEqual(written, [])
    assert.equal(itemOf(9)?.status, 'Backlog', 'the issue was added to the board, so the copy holds it though it was not taken')
  })
})

describe('take and release name the repository', () => {
  it('property: a bare number is refused for take and release, whatever the number, and nothing is written, added or put into the copy', () => {
    const added: string[] = []
    const base_ = ports()
    const on = { ...base_, writer: { ...base_.writer, addNewToBoard: (repo: string, number: number) => { added.push(`${repo}#${number}`); return { onBoard: { team: 'another' } } } } }
    for (const verb of ['take', 'release']) {
      for (const number of [1, 3, 9, 330, 2798]) {
        assert.match(run([verb, String(number)], { as: 'Alice' }, on), /^pass the repository with the number: <repo>#<number>, where the repository is one of: app, app-mobile/, `${verb} ${number}`)
      }
    }
    assert.deepEqual([written, added, loadSnapshot(p)?.items.length], [[], [], 8])
  })

  it('accepts a bare number only when the team has one repository', () => {
    const single = { ...config, repos: [config.repos[0] as string] } as Config
    assert.equal(boardCommand(p, single, ports(), ['take', '1'], { as: 'Alice' }), 'app#1: In Progress, assigned to Alice')
  })
})

describe('scrum board take --status-only', () => {
  const only = { as: 'Zed', 'status-only': true as const }

  it('writes the Status alone, for a member the Assigned to field has no option for, and leaves the assignee', () => {
    assert.equal(run(['take', 'app#1'], only), 'app#1: In Progress, assignee left as it is')
    assert.deepEqual(written, ['status 1 In Progress'])
    assert.deepEqual([itemOf(1)?.status, itemOf(1)?.assignee], ['In Progress', null])
  })

  it('writes nothing for an item that is In Progress already', () => {
    assert.match(run(['take', 'app#5'], { as: 'Bob', 'status-only': true }), /^app#5: In Progress/)
    assert.deepEqual(written, [])
  })

  it('follows the rule of take: not an item of someone else, a closed issue, a blocked one, or a pull request', () => {
    for (const [ref, why] of [['app#2', /assigned to Bob/], ['app#6', /not an open issue/], ['app#4', /blocked/], ['app#7', /pull request/]] as const) {
      assert.match(run(['take', ref], only), new RegExp(`^not taken: .*${why.source}`), ref)
    }
    assert.deepEqual(written, [])
  })
})

describe('a take whose assignee the board did not keep', () => {
  /** Ports whose board answers `read` when it is read again after the write. */
  const reading = (read: () => readonly BoardItem[]) => {
    const on = ports()
    return { ...on, board: { ...on.board, fetchSnapshot: () => snapshot(read()) } }
  }

  it('is not taken when the name is no option of the field: it says so, and Status and the board copy are left as they were', () => {
    const result = run(['take', 'app#1'], { as: 'Zed' }, reading(() => [issue(1, { status: 'Next' })]))
    assert.match(result, /^not taken: .*app#1 still has no assignee on the board after the write: the Assigned to field probably has no option named Zed/)
    assert.deepEqual(written, ['assign 1 Zed'])
    assert.deepEqual([itemOf(1)?.status, itemOf(1)?.assignee], ['Next', null])
  })

  it('names another assignee the board holds', () => {
    const result = run(['take', 'app#1'], { as: 'Zed' }, reading(() => [issue(1, { status: 'Next', assignee: 'Bob' })]))
    assert.match(result, /still has Bob on the board after the write/)
    assert.deepEqual(written, ['assign 1 Zed'])
  })

  it('is taken when the board holds the member, and the copy follows', () => {
    const result = run(['take', 'app#1'], { as: 'Zed' }, reading(() => [issue(1, { status: 'Next', assignee: 'Zed' })]))
    assert.equal(result, 'app#1: In Progress, assigned to Zed')
    assert.deepEqual(written, ['assign 1 Zed', 'status 1 In Progress'])
    assert.deepEqual([itemOf(1)?.status, itemOf(1)?.assignee], ['In Progress', 'Zed'])
  })

  it('is taken as before when the board cannot be read again', () => {
    const unreadable = reading(() => {
      throw new Error('rate limited')
    })
    assert.match(run(['take', 'app#1'], { as: 'Zed' }, unreadable), /^app#1: In Progress, assigned to Zed/)
  })

  it('is taken as before when the item is not in what was read', () => {
    assert.match(run(['take', 'app#1'], { as: 'Zed' }, reading(() => [])), /^app#1: In Progress, assigned to Zed/)
  })

  it('does not read the board again for an item that is the member\'s already (nothing was written)', () => {
    let reads = 0
    const result = run(['take', 'app#8'], { as: 'Alice' }, reading(() => (reads += 1, [issue(8, { status: 'Next', assignee: 'Bob' })])))
    assert.match(result, /^app#8: In Progress/)
    assert.equal(reads, 0)
  })
})
