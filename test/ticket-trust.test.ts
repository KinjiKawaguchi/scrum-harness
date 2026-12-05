import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isTrustedAssociation, trustedComments } from '../src/tickets/trust.ts'

describe('who runs the repository', () => {
  it('is the owner, a member of its organization, or a collaborator, and nobody else', () => {
    for (const one of ['OWNER', 'MEMBER', 'COLLABORATOR']) assert.equal(isTrustedAssociation(one), true, one)
    for (const one of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'MANNEQUIN', '', 'owner', 'OWNER ']) assert.equal(isTrustedAssociation(one), false, one)
  })

  it('keeps the comments of those people in order, and counts the rest', () => {
    const at = (body: string, authorAssociation: string) => ({ body, createdAt: '2026-12-01T00:00:00Z', authorAssociation })
    const found = trustedComments([at('a', 'MEMBER'), at('b', 'NONE'), at('c', 'COLLABORATOR'), at('d', '')])
    assert.deepEqual(found.kept.map((comment) => comment.body), ['a', 'c'])
    assert.equal(found.others, 2)
    assert.deepEqual(trustedComments([]), { kept: [], others: 0 })
  })
})
