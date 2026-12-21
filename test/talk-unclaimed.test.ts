import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMessage, settle, type StoredMessage } from '../src/talk/store.ts'
import { lintTalkUnclaimed, readWaitingMessages, UNCLAIMED_MINUTES } from '../src/talk/unclaimed.ts'
import { NOW } from './helpers.ts'

const minutesAgo = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const stored = (id: string, participant: string, at: string): StoredMessage => ({
  id, to: participant, participant, at, expiresAt: new Date(Date.parse(at) + 3_600_000).toISOString(), by: 'owner', signed: {}, definitionVersion: 1, state: 'queued',
})
const ids = ['a'.repeat(32), 'b'.repeat(32), 'c'.repeat(32)]

describe('messages that wait for a session', () => {
  it('reads the queued messages of the members, and not those that were delivered', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-unclaimed-'))
    const first = stored(ids[0] as string, 'Lead', minutesAgo(30))
    createMessage(dir, first)
    createMessage(dir, stored(ids[1] as string, 'SWE1', minutesAgo(5)))
    settle(dir, first, { state: 'delivered' })
    assert.deepEqual(readWaitingMessages(dir).map((one) => [one.participant, one.id]), [['SWE1', ids[1]]])
  })
  it('reads nothing where there is no inbox', () => {
    assert.deepEqual(readWaitingMessages(join(tmpdir(), 'scrum-unclaimed-none')), [])
  })
})

describe('M-TALK-UNCLAIMED', () => {
  const waiting = (id: string, participant: string, minutes: number) => ({ id, participant, at: minutesAgo(minutes) })

  it('says nothing for a message that has not waited long, or for none', () => {
    assert.deepEqual(lintTalkUnclaimed([], NOW), [])
    assert.deepEqual(lintTalkUnclaimed([waiting(ids[0] as string, 'Lead', UNCLAIMED_MINUTES - 1)], NOW), [])
  })
  it('names the member and how to start it by name once a message has waited', () => {
    const found = lintTalkUnclaimed([waiting(ids[0] as string, 'Lead', UNCLAIMED_MINUTES)], NOW)
    assert.equal(found.length, 1)
    assert.equal(found[0]?.rule, 'M-TALK-UNCLAIMED')
    assert.equal(found[0]?.subject, 'Lead')
    assert.equal(found[0]?.severity, 'medium')
    assert.match(found[0]?.message ?? '', /Lead has waited 10 min/)
    assert.match(found[0]?.fix ?? '', /member stop Lead/)
    assert.match(found[0]?.fix ?? '', /member start Lead --resume/)
  })
  it('is one finding for each member, for its oldest message', () => {
    const found = lintTalkUnclaimed([waiting(ids[1] as string, 'Lead', 20), waiting(ids[0] as string, 'Lead', 40), waiting(ids[2] as string, 'SWE1', 15)], NOW)
    assert.deepEqual(found.map((one) => one.subject).toSorted(), ['Lead', 'SWE1'])
    assert.match(found.find((one) => one.subject === 'Lead')?.message ?? '', /waited 40 min/)
  })
})
