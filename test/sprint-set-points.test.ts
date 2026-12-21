import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { githubBoardWriter } from '../src/adapters/github/board-writer.ts'
import { loadSnapshot, saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import type { Config } from '../src/config.ts'
import { basisComment, MOST_BASIS_CHARACTERS, setPointsCommand } from '../src/sprint/set-points.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const config: Config = { ...base, sprint: { checkpoints: ['10:00'], utcOffset: '+09:00', pointsField: 'Points', pointBudgets: { '1': 1, '2': 1, '3': 2, '5': 3, '8': 5 } } }
let p: Paths
let written: string[]
let comments: string[]

const ports = (options: { readonly failWrite?: boolean; readonly failComment?: boolean; readonly canSet?: boolean } = {}) => {
  const unused = fakePorts()
  const writer = options.canSet === false ? unused.writer : { ...unused.writer, setPoints: (item: BoardItem, points: number) => {
    if (options.failWrite === true) throw new Error('gh failed')
    written.push(`${item.number} ${points}`)
  } }
  return { ...unused, writer, issues: { ...unused.issues, addComment: (item: BoardItem, body: string) => {
    if (options.failComment === true) throw new Error('comment refused')
    comments.push(`${item.number}: ${body}`)
  } } }
}
const set = (words: readonly string[], flags: Record<string, string | true> = { basis: 'like the list page, one query more' }, on = ports()) => setPointsCommand(p, config, on, ['set', ...words], flags, NOW)
const pointsOf = (number: number) => loadSnapshot(p)?.items.find((one) => one.number === number)?.points

beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-set-points-')))
  written = []
  comments = []
  saveSnapshot(p, snapshot([issue(1, { status: 'In Progress' }), issue(2, { status: 'Next', points: 2 })]))
})

describe('scrum points set', () => {
  it('writes the points to the board and the basis to the issue, and keeps the points in the board copy', () => {
    assert.equal(set(['app#1', '3']), 'app#1: 3 points, with the basis written on the issue')
    assert.deepEqual(written, ['1 3'])
    assert.deepEqual(comments, [`1: ${basisComment(3, 'like the list page, one query more')}`])
    assert.equal(pointsOf(1), 3)
  })

  it('takes only a tier, and says which', () => {
    assert.match(set(['app#1', '4']), /4 is not one of the tiers \(1, 2, 3, 5, 8\)/)
    assert.match(set(['app#1', 'many']), /not one of the tiers/)
    assert.deepEqual(written, [])
    assert.equal(pointsOf(1), undefined)
  })

  it('needs a basis of one line that is not longer than the limit', () => {
    assert.match(set(['app#1', '3'], {}), /give the basis in one line/)
    assert.match(set(['app#1', '3'], { basis: true }), /give the basis in one line/)
    assert.match(set(['app#1', '3'], { basis: '   ' }), /give the basis in one line/)
    assert.match(set(['app#1', '3'], { basis: 'x'.repeat(MOST_BASIS_CHARACTERS + 1) }), /give the basis in one line/)
    assert.deepEqual(written, [])
  })

  it('writes a basis of several lines as one', () => {
    set(['app#1', '2'], { basis: 'first\nsecond   third' })
    assert.deepEqual(comments, [`1: ${basisComment(2, 'first second third')}`])
  })

  it('wants the repository with the number when the team has several', () => {
    assert.match(set(['1', '3']), /name the issue with its repository/)
    assert.match(set([], {}), /name the issue with its repository/)
  })

  it('does not write for an item the board copy does not have, or when the board cannot be written', () => {
    assert.match(set(['app#9', '3']), /app#9 is not in this team's part of the board copy/)
    assert.match(set(['app#1', '3'], undefined, ports({ canSet: false })), /cannot be given story points/)
    assert.equal(pointsOf(1), undefined)
  })

  it('leaves the copy as it was when the write fails, and says why', () => {
    assert.match(set(['app#1', '3'], undefined, ports({ failWrite: true })), /could not write the points of app#1: gh failed/)
    assert.equal(pointsOf(1), undefined)
    assert.deepEqual(comments, [])
  })

  it('keeps the points when the comment fails, and gives the words to write by hand', () => {
    const text = set(['app#1', '5'], undefined, ports({ failComment: true }))
    assert.match(text, /app#1: 5 points\. The basis could not be written on the issue \(comment refused\): write it as a comment, "Points: 5 Basis: like the list page, one query more"/)
    assert.equal(pointsOf(1), 5)
  })

  it('says so when the team has no sprint section', () => {
    assert.match(setPointsCommand(p, base, ports(), ['set', 'app#1', '3'], { basis: 'b' }, NOW), /no sprint section/)
  })
})

describe('the GitHub writer of points', () => {
  it('writes the number into the points field of the item, and is there only with a sprint section', () => {
    const calls: string[][] = []
    const run = (args: readonly string[]): string => {
      calls.push([...args])
      return args[0] === 'api' ? 'FIELD_POINTS\n' : ''
    }
    const writer = githubBoardWriter(config, () => '', run)
    writer.setPoints?.(issue(7, { itemId: 'ITEM_7' }), 5)
    assert.deepEqual(calls[1], ['project', 'item-edit', '--project-id', config.projectId, '--id', 'ITEM_7', '--field-id', 'FIELD_POINTS', '--number', '5'])
    assert.ok(calls[0]?.includes('name=Points'))
    assert.equal(githubBoardWriter(base, () => '', run).setPoints, undefined)
  })
})
