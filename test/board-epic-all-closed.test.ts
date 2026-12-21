import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeNodes, type RawNode } from '../src/adapters/github/item-node.ts'
import { lintBoard } from '../src/board/rules.ts'
import { config, issue, NOW, snapshot } from './helpers.ts'

const lint = (items: Parameters<typeof snapshot>[0]) => lintBoard(snapshot(items), config, NOW).filter((finding) => finding.rule === 'B-EPIC-ALL-CLOSED')

describe('the closed sub-issues of an issue', () => {
  const node = (summary: object): RawNode => ({ id: 'PVTI_1', type: 'ISSUE', content: { number: 5, title: 't', state: 'OPEN', repository: { nameWithOwner: 'acme/app' }, ...summary } }) as RawNode

  it('are read with their number, and neither when the summary was not read', () => {
    const [read] = normalizeNodes([node({ subIssuesSummary: { total: 3, completed: 2 } })])
    assert.deepEqual([read?.subIssues, read?.subIssuesCompleted], [3, 2])
    const [unread] = normalizeNodes([node({})])
    assert.equal('subIssuesCompleted' in (unread ?? {}), false)
  })
})

describe('B-EPIC-ALL-CLOSED', () => {
  it('names an open issue whose sub-issues are all closed, and says what to do', () => {
    const found = lint([issue(5, { subIssues: 3, subIssuesCompleted: 3 })])
    assert.equal(found.length, 1)
    assert.equal(found[0]?.severity, 'low')
    assert.equal(found[0]?.subject, 'app#5')
    assert.match(found[0]?.message ?? '', /app#5 is open, and every one of its 3 sub-issues is closed: it is ready to close, or work that belongs to it is not filed under it/)
    assert.match(found[0]?.fix ?? '', /Part of #5/)
  })

  it('is silent while one sub-issue is open, with no sub-issues, when the count was not read, for a closed issue, and for a pull request', () => {
    assert.deepEqual(lint([issue(5, { subIssues: 3, subIssuesCompleted: 2 })]), [])
    assert.deepEqual(lint([issue(5, { subIssues: 0, subIssuesCompleted: 0 })]), [])
    assert.deepEqual(lint([issue(5, { subIssues: 3 })]), [])
    assert.deepEqual(lint([issue(5, { subIssuesCompleted: 3 })]), [])
    assert.deepEqual(lint([issue(5, { subIssues: 3, subIssuesCompleted: 3, state: 'CLOSED' })]), [])
    assert.deepEqual(lint([issue(5, { subIssues: 3, subIssuesCompleted: 3, kind: 'pr' })]), [])
  })
})
