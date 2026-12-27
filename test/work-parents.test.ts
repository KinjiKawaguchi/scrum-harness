import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { effectivePriority, itemsByRef, parentChain } from '../src/board/priority.ts'
import { label } from '../src/board/rules.ts'
import { workItems } from '../src/agency-runtime/work.ts'
import { config, issue, NOW } from './helpers.ts'

const refOf = (number: number): string => label(issue(number))
const workOf = (items: Parameters<typeof itemsByRef>[0], epicRefs: readonly string[] = []) =>
  workItems(items, config, NOW.toISOString(), new Set(epicRefs), undefined, itemsByRef(items))

describe('the parents of an item', () => {
  it('are its parent, that parent\'s parent and so on, nearest first and top-most last, with no fixed depth', () => {
    const items = [issue(1, { epic: refOf(2) }), issue(2, { epic: refOf(3) }), issue(3, { epic: refOf(4) }), issue(4, { epic: refOf(5) }), issue(5)]
    assert.deepEqual(parentChain(items[0]!, itemsByRef(items)).map(label), [2, 3, 4, 5].map(refOf))
    assert.deepEqual(parentChain(items[4]!, itemsByRef(items)), [])
  })

  it('end at a link that leads back to the item itself or to an item already in the chain, and at a parent the board does not have', () => {
    const loop = [issue(1, { epic: refOf(2) }), issue(2, { epic: refOf(3) }), issue(3, { epic: refOf(1) })]
    assert.deepEqual(parentChain(loop[0]!, itemsByRef(loop)).map(label), [2, 3].map(refOf))
    const inner = [issue(1, { epic: refOf(2) }), issue(2, { epic: refOf(3) }), issue(3, { epic: refOf(2) })]
    assert.deepEqual(parentChain(inner[0]!, itemsByRef(inner)).map(label), [2, 3].map(refOf))
    const own = [issue(1, { epic: refOf(1) })]
    assert.deepEqual(parentChain(own[0]!, itemsByRef(own)), [])
    const missing = [issue(1, { epic: refOf(9) })]
    assert.deepEqual(parentChain(missing[0]!, itemsByRef(missing)), [])
  })
})

describe('the priority an item is ordered by', () => {
  it('is its own, else that of its nearest parent that has one, however far up, and none when no one on the chain has one', () => {
    const items = [issue(1, { epic: refOf(2) }), issue(2, { epic: refOf(3) }), issue(3, { epic: refOf(4) }), issue(4, { priority: 'high' }), issue(5, { priority: 'low', epic: refOf(4) }), issue(6, { epic: refOf(7) }), issue(7)]
    const itemOf = itemsByRef(items)
    assert.equal(effectivePriority(items[0]!, itemOf), 'high', 'from a great-grandparent')
    assert.equal(effectivePriority(items[4]!, itemOf), 'low', 'its own')
    assert.equal(effectivePriority(items[5]!, itemOf), null)
    const nearer = [issue(1, { epic: refOf(2) }), issue(2, { priority: 'medium', epic: refOf(3) }), issue(3, { priority: 'highest' })]
    assert.equal(effectivePriority(nearer[0]!, itemsByRef(nearer)), 'medium', 'the nearest, not the highest')
    const loop = [issue(1, { epic: refOf(2) }), issue(2, { epic: refOf(1) })]
    assert.equal(effectivePriority(loop[0]!, itemsByRef(loop)), null, 'a loop does not hang it')
  })
})

describe('a work item of the view', () => {
  const items = [issue(1, { epic: refOf(2), title: 'the work' }), issue(2, { epic: refOf(3), title: 'the middle' }), issue(3, { title: 'the top', priority: 'high' }), issue(4, { title: 'alone' }), issue(5, { title: 'ranked', priority: 'low', epic: refOf(3) })]
  const work = workOf(items, [2, 3].map(refOf))

  it('names its parents with their titles, nearest first, and leaves the field out when it has none', () => {
    assert.deepEqual(work.find((one) => one.ref === refOf(1))?.parents?.map(({ ref, title }) => ({ ref, title })), [{ ref: refOf(2), title: 'the middle' }, { ref: refOf(3), title: 'the top' }])
    assert.equal('parents' in (work.find((one) => one.ref === refOf(4)) ?? {}), false)
  })

  it('says of each parent of a chain of three what the board says of it', () => {
    const chain = [
      issue(1, { epic: refOf(2) }),
      issue(2, { epic: refOf(3), title: 'the nearest', status: 'In Progress', assignee: 'alice', priority: 'low', subIssues: 3, subIssuesCompleted: 1 }),
      issue(3, { epic: refOf(4), title: 'the middle', status: 'Next', subIssues: 1, subIssuesCompleted: 0 }),
      issue(4, { title: 'the top', state: 'CLOSED', status: 'In Progress', priority: 'high', subIssues: 1, subIssuesCompleted: 1 }),
    ]
    assert.deepEqual(workOf(chain, [2, 3, 4].map(refOf)).find((one) => one.ref === refOf(1))?.parents, [
      { ref: refOf(2), title: 'the nearest', status: 'inProgress', assignee: 'alice', priority: 'low', effectivePriority: 'low', children: { total: 3, done: 1 } },
      { ref: refOf(3), title: 'the middle', status: 'next', effectivePriority: 'high', children: { total: 1, done: 0 } },
      { ref: refOf(4), title: 'the top', status: 'done', priority: 'high', effectivePriority: 'high', children: { total: 1, done: 1 } },
    ])
  })

  it('leaves out of a parent each field the board does not have for it', () => {
    const chain = [issue(1, { epic: refOf(2) }), issue(2, { title: 'bare', status: null, assignee: '' }), issue(3, { epic: refOf(4) }), issue(4, { title: 'half', status: 'Elsewhere', subIssues: 2 })]
    const found = workOf(chain, [2, 4].map(refOf))
    assert.deepEqual(found.find((one) => one.ref === refOf(1))?.parents, [{ ref: refOf(2), title: 'bare' }])
    assert.deepEqual(found.find((one) => one.ref === refOf(3))?.parents, [{ ref: refOf(4), title: 'half' }])
  })

  it('gives its own priority, and the priority it is ordered by, and leaves each out when there is none', () => {
    const one = work.find((item) => item.ref === refOf(1))
    assert.deepEqual([one?.priority, one?.effectivePriority], [undefined, 'high'], 'inherited from the top of its chain')
    const ranked = work.find((item) => item.ref === refOf(5))
    assert.deepEqual([ranked?.priority, ranked?.effectivePriority], ['low', 'low'])
    const alone = work.find((item) => item.ref === refOf(4))
    assert.equal('priority' in (alone ?? {}) || 'effectivePriority' in (alone ?? {}), false)
  })
})
