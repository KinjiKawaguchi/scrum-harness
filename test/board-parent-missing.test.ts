import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { itemNodeSelection, normalizeNodes, partOfOf, type RawNode } from '../src/adapters/github/item-node.ts'
import { lintBoard } from '../src/board/rules.ts'
import { config, issue, NOW, REPO, snapshot } from './helpers.ts'

const lint = (items: Parameters<typeof snapshot>[0]) => lintBoard(snapshot(items), config, NOW).filter((finding) => finding.rule === 'B-PARENT-MISSING')

describe('the issue a body says it is part of', () => {
  const repo = 'acme/app'
  it('is read from a line that starts with Part of', () => {
    assert.equal(partOfOf('Why\n\nPart of #12\n\nGenerated', repo), 'app#12')
    assert.equal(partOfOf('  part of #7', repo), 'app#7')
    assert.equal(partOfOf('Part of acme/tools#3', repo), 'tools#3')
    assert.equal(partOfOf('Part of #4 and Part of #5', repo), 'app#4')
  })

  it('is null when there is no such line, or the repository is another owner\'s', () => {
    assert.equal(partOfOf('This is a part of #12', repo), null)
    assert.equal(partOfOf('See Part of #12 above', repo), null)
    assert.equal(partOfOf('Part of other/app#3', repo), null)
    assert.equal(partOfOf('Part of 12', repo), null)
    assert.equal(partOfOf('', repo), null)
  })

  it('is set on a board item only when the body was read', () => {
    const node = (content: object): RawNode => ({ id: 'PVTI_1', type: 'ISSUE', content: { number: 5, title: 't', state: 'OPEN', repository: { nameWithOwner: 'acme/app' }, ...content } }) as RawNode
    assert.equal(normalizeNodes([node({ body: 'Part of #2' })])[0]?.partOf, 'app#2')
    assert.equal(normalizeNodes([node({ body: 'No parent named' })])[0]?.partOf, null)
    assert.equal('partOf' in (normalizeNodes([node({})])[0] ?? {}), false)
  })
})

describe('the item query', () => {
  it('asks for the body of an issue together with its parent, and for no body of a pull request', () => {
    const selection = itemNodeSelection(config)
    assert.match(selection, /\.\.\. on Issue\{.*parent\{ number repository\{ nameWithOwner \} \} body/)
    assert.doesNotMatch(selection.split('... on PullRequest')[1] ?? '', /\bbody\b/)
  })
})

describe('B-PARENT-MISSING', () => {
  it('names an open issue that says Part of #N and has no parent, with the command that sets it', () => {
    const found = lint([issue(5, { partOf: 'app#2', epic: null })])
    assert.equal(found.length, 1)
    assert.equal(found[0]?.subject, 'app#5')
    assert.match(found[0]?.message ?? '', /app#5 says it is part of app#2, but it has no parent issue/)
    assert.equal(found[0]?.fix, `gh api repos/${REPO.split('/')[0]}/app/issues/2/sub_issues -F sub_issue_id=$(gh api repos/${REPO}/issues/5 --jq .id)`)
  })

  it('is silent when the parent is set, when no parent was read, when nothing is named, or for a closed issue or itself', () => {
    assert.deepEqual(lint([issue(5, { partOf: 'app#2', epic: 'app#2' })]), [])
    assert.deepEqual(lint([issue(5, { partOf: 'app#2' })]), [])
    assert.deepEqual(lint([issue(5, { partOf: null, epic: null })]), [])
    assert.deepEqual(lint([issue(5, { partOf: 'app#2', epic: null, state: 'CLOSED' })]), [])
    assert.deepEqual(lint([issue(5, { partOf: 'app#5', epic: null })]), [])
  })
})
