import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { sendProblemOf } from '../src/talk/send-problem.ts'

describe('what a send that was not taken says of why', () => {
  it('says the node\'s reason as it is, and that the node could not be reached', () => {
    assert.equal(sendProblemOf({ kind: 'refused', reason: 'no such agent' }), 'the node refused it: no such agent')
    assert.equal(sendProblemOf({ kind: 'unreachable', reason: 'timeout' }), 'the node could not be reached: timeout')
  })

  it('points at the node\'s log for a refusal that says only "not found", and for no other', () => {
    const hinted = sendProblemOf({ kind: 'refused', reason: 'Refused (404): not found' })
    assert.match(hinted, /^the node refused it: Refused \(404\): not found \(the node gives a caller no reason for this kind of refusal; its log has it: `agency logs`/)
    assert.match(hinted, /takes calls from other addresses only \(the node grants a key once, so taking calls from more addresses needs a new key\)/)
    assert.doesNotMatch(sendProblemOf({ kind: 'refused', reason: 'Refused (404): this node runs no team personal/epic-808' }), /agency logs/)
    assert.doesNotMatch(sendProblemOf({ kind: 'unreachable', reason: 'not found' }), /agency logs/)
  })
})
