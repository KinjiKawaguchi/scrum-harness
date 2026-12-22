import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addFieldOption } from '../src/adapters/github/add-option.ts'
import { githubBoardWriter } from '../src/adapters/github/board-writer.ts'
import type { GhRun } from '../src/adapters/github/gh.ts'
import { boardCommand } from '../src/board/board-command.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config } from './helpers.ts'

type Stored = { id: string; name: string; color: string; description: string }

/**
 * A board's single-select field as GitHub keeps it: writing the options replaces them, an option written with the id of one there is that option, and one written
 * without an id is a new option, so the items that had an option the write does not name by its id lose their value. `mode` makes the board do other than it should.
 */
function fakeBoard(options: readonly Stored[], values: readonly (string | null)[], mode: 'keeps' | 'forgets-ids' | 'clears-values' | 'swaps-values' | 'adds-during-count' = 'keeps') {
  const state = { options: [...options], values: [...values], next: 100, isCounted: false }
  const calls: string[] = []
  const entry = /\{(?:id:("(?:[^"\\]|\\.)*"),)?name:("(?:[^"\\]|\\.)*"),color:([A-Z_]+),description:("(?:[^"\\]|\\.)*")\}/g
  const run: GhRun = (args) => {
    const query = args.find((one) => one.startsWith('query='))?.slice('query='.length) ?? ''
    calls.push(query.startsWith('mutation') ? 'write' : query.includes('items(') ? 'count' : 'read')
    if (query.startsWith('mutation')) {
      const written = [...query.matchAll(entry)].map((one) => ({ id: one[1] === undefined || mode === 'forgets-ids' ? undefined : (JSON.parse(one[1]) as string), name: JSON.parse(one[2] ?? '""') as string, color: one[3] ?? '', description: JSON.parse(one[4] ?? '""') as string }))
      const next = written.map((one) => ({ ...one, id: one.id ?? `new-${(state.next += 1)}` }))
      const kept = new Set(next.map((one) => one.id))
      state.values = state.values.map((value) => (value !== null && kept.has(value) && mode !== 'clears-values' ? value : null))
      state.options = next
      if (mode === 'swaps-values') {
        const lostAt = state.values.findIndex((value) => value !== null)
        const gainedAt = state.values.findIndex((value) => value === null)
        state.values = state.values.map((value, index) => (index === lostAt ? null : index === gainedAt ? 'id-alice' : value))
      }
      return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { id: 'field-1' } } } })
    }
    if (query.includes('items(')) {
      const after = Number(args.find((one) => one.startsWith('after='))?.slice('after='.length) ?? '0')
      if (mode === 'adds-during-count' && !state.isCounted) state.options = [...state.options, { id: 'id-carol', name: 'carol', color: 'GREEN', description: '' }]
      state.isCounted = true
      const page = state.values.slice(after, after + 100)
      return JSON.stringify({ data: { node: { items: { pageInfo: { hasNextPage: after + 100 < state.values.length, endCursor: String(after + 100) }, nodes: page.map((value, index) => ({ id: `item-${after + index}`, content: { number: after + index + 1 }, value: value === null ? null : { optionId: value } })) } } } })
    }
    return JSON.stringify({ data: { node: { field: { id: 'field-1', options: state.options } } } })
  }
  return { state, calls, run }
}

const ONE: Stored = { id: 'id-alice', name: 'alice', color: 'BLUE', description: 'say "hi"\\n' }
const TWO: Stored = { id: 'id-bob', name: 'bob', color: 'RED', description: '' }

describe('adding an option to a single-select field of the board', () => {
  it('adds it, and the options there were keep their ids, their colours, their text, and the items that have them', () => {
    const board = fakeBoard([ONE, TWO], ['id-alice', 'id-bob', null, 'id-alice'])
    assert.equal(addFieldOption(board.run, config, 'Assigned to', 'carol'), 'added')
    assert.deepEqual(board.state.options.slice(0, 2), [ONE, TWO])
    assert.deepEqual(board.state.options.map((one) => one.name), ['alice', 'bob', 'carol'])
    assert.deepEqual(board.state.values, ['id-alice', 'id-bob', null, 'id-alice'])
  })

  it('writes nothing when the field has the name already, in any case', () => {
    const board = fakeBoard([ONE, TWO], ['id-alice'])
    assert.equal(addFieldOption(board.run, config, 'Assigned to', 'ALICE'), 'exists')
    assert.deepEqual(board.calls, ['read'])
  })

  it('says so, and names what was lost, when the board makes the options anew', () => {
    const board = fakeBoard([ONE, TWO], ['id-alice', 'id-bob'], 'forgets-ids')
    assert.throws(() => addFieldOption(board.run, config, 'Assigned to', 'carol'), /2 of the 2 there were are not as they were \(alice, bob\): the items that had them have lost their value: #1 \(alice\), #2 \(bob\)/)
  })

  it('says so when the board keeps the options and clears the values of the items, and which items had which option', () => {
    const board = fakeBoard([ONE, TWO], ['id-alice', 'id-bob', 'id-bob'], 'clears-values')
    assert.throws(() => addFieldOption(board.run, config, 'Assigned to', 'carol'), /3 items lost the value in it: #1 \(alice\), #2 \(bob\), #3 \(bob\)/)
  })

  it('says so when one item lost its value and another got one, so that the number of items with a value is the same', () => {
    const board = fakeBoard([ONE, TWO], ['id-bob', null, 'id-alice'], 'swaps-values')
    assert.throws(() => addFieldOption(board.run, config, 'Assigned to', 'carol'), /1 item lost the value in it: #1 \(bob\)/)
  })

  it('keeps an option that someone added while the items were read', () => {
    const board = fakeBoard([ONE, TWO], ['id-alice', 'id-bob'], 'adds-during-count')
    assert.equal(addFieldOption(board.run, config, 'Assigned to', 'dave'), 'added')
    assert.deepEqual(board.state.options.map((one) => one.name), ['alice', 'bob', 'carol', 'dave'])
    assert.deepEqual(board.state.values, ['id-alice', 'id-bob'])
  })

  it('says the name is an option already when someone added it while the items were read', () => {
    const board = fakeBoard([ONE, TWO], ['id-alice'], 'adds-during-count')
    assert.equal(addFieldOption(board.run, config, 'Assigned to', 'carol'), 'exists')
    assert.equal(board.calls.includes('write'), false)
  })

  it('adds one at a time on a machine: a second add while one runs is refused, and the lock is let go afterwards', () => {
    const lockDir = mkdtempSync(join(tmpdir(), 'scrum-add-option-lock-'))
    writeFileSync(join(lockDir, 'add-option.lock'), String(process.ppid))
    const board = fakeBoard([ONE], ['id-alice'])
    assert.throws(() => addFieldOption(board.run, config, 'Assigned to', 'carol', lockDir), /another add-option is running on this machine/)
    assert.deepEqual(board.calls, [])
    rmSync(join(lockDir, 'add-option.lock'))
    assert.equal(addFieldOption(board.run, config, 'Assigned to', 'carol', lockDir), 'added')
    assert.equal(existsSync(join(lockDir, 'add-option.lock')), false)
    assert.throws(() => addFieldOption(() => { throw new Error('gh failed') }, config, 'Assigned to', 'dave', lockDir), /gh failed/)
    assert.equal(existsSync(join(lockDir, 'add-option.lock')), false)
  })

  it('counts the items of every page', () => {
    const board = fakeBoard([ONE], Array.from({ length: 250 }, () => 'id-alice'), 'clears-values')
    assert.throws(() => addFieldOption(board.run, config, 'Assigned to', 'carol'), /250 items lost the value/)
  })

  it('writes no name that is not made of letters, digits, and _ . -', () => {
    for (const name of ['', 'a b', 'a"b', 'a\\b', '-a', 'x}]){', 'x'.repeat(65), 'a\nb']) {
      const board = fakeBoard([ONE], [])
      assert.throws(() => addFieldOption(board.run, config, 'Assigned to', name), /is not a name an option can have/, JSON.stringify(name))
      assert.deepEqual(board.calls, [], JSON.stringify(name))
    }
  })

  it('writes nothing when an option cannot be read', () => {
    const board = fakeBoard([ONE], [])
    const broken: GhRun = (args) => (args.some((one) => one.includes('mutation')) ? board.run(args) : JSON.stringify({ data: { node: { field: { id: 'field-1', options: [{ id: 'id-alice', name: 'alice' }] } } } }))
    assert.throws(() => addFieldOption(broken, config, 'Assigned to', 'carol'), /could not be read, so none is added/)
    assert.deepEqual(board.calls, [])
  })

  it('says so when the board has no such field', () => {
    assert.throws(() => addFieldOption(() => JSON.stringify({ data: { node: { field: null } } }), config, 'Assigned to', 'carol'), /no single-select field "Assigned to"/)
  })
})

describe('scrum board add-option', () => {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-add-option-')))
  const run = (positional: readonly string[], addAssigneeOption?: (name: string) => 'added' | 'exists') => {
    const base = fakePorts()
    return boardCommand(p, config, { ...base, writer: { ...base.writer, ...(addAssigneeOption === undefined ? {} : { addAssigneeOption }) } }, positional, {})
  }

  it('adds the name to the field the configuration calls the assignee, and says that the options and the items are as they were', () => {
    const asked: string[] = []
    const text = run(['add-option', ' Epic9Worker '], (name) => (asked.push(name), 'added'))
    assert.deepEqual(asked, ['Epic9Worker'])
    assert.match(text, /added "Epic9Worker" to the options of "Assigned to"; the options there were and the items that have them are as they were/)
  })

  it('says the name is an option already, and that nothing could be added', () => {
    assert.match(run(['add-option', 'alice'], () => 'exists'), /is an option of "Assigned to" already/)
    assert.match(run(['add-option', 'alice'], () => { throw new Error('gh failed') }), /could not add "alice": gh failed/)
    assert.match(run(['add-option', 'alice']), /cannot add an option from here/)
    assert.match(run(['add-option']), /pass the name to add/)
  })

  it('goes through the board writer of the GitHub adapter, with the field the configuration names', () => {
    const board = fakeBoard([ONE], ['id-alice'])
    const writer = githubBoardWriter(config, () => undefined, board.run)
    assert.equal(writer.addAssigneeOption?.('carol'), 'added')
    assert.deepEqual(board.state.options.map((one) => one.name), ['alice', 'carol'])
  })
})
