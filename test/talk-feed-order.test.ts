import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendFeed, inTimeOrder, readFeed, type FeedEntry } from '../src/talk/store.ts'

const ID = '00112233445566778899aabbccddeeff'
const entry = (seq: number, at: string): FeedEntry => ({ seq, id: `x-${seq}`, at, kind: 'expired', member: 'owner', participant: 'SWE1', message: ID })
const dirOf = (): string => mkdtempSync(join(tmpdir(), 'scrum-feed-order-'))

describe('the conversation feed is oldest first', () => {
  it('keeps a feed in order as it is', () => {
    const entries = [entry(1, '2026-12-10T18:06:12.805Z'), entry(2, '2026-12-10T18:06:50.230Z')]
    assert.deepEqual(inTimeOrder(entries), entries)
  })
  it('lifts an entry that is stamped before the one it follows, and only that one', () => {
    const entries = [entry(46, '2026-12-10T18:06:12.805Z'), entry(47, '2026-12-10T18:06:50.616Z'), entry(48, '2026-12-10T18:06:50.230Z'), entry(49, '2026-12-10T18:07:12.354Z')]
    assert.deepEqual(inTimeOrder(entries).map((one) => one.at), ['2026-12-10T18:06:12.805Z', '2026-12-10T18:06:50.616Z', '2026-12-10T18:06:50.616Z', '2026-12-10T18:07:12.354Z'])
    assert.equal(entries[2]?.at, '2026-12-10T18:06:50.230Z')
  })
  it('reads a feed file that holds such a pair in order, and does not rewrite it', () => {
    const dir = dirOf()
    const lines = [entry(1, '2026-12-10T18:06:50.616Z'), entry(2, '2026-12-10T18:06:50.230Z')].map((one) => JSON.stringify(one)).join('\n')
    writeFileSync(join(dir, 'feed.jsonl'), `${lines}\n`)
    assert.deepEqual(readFeed(dir).map((one) => one.at), ['2026-12-10T18:06:50.616Z', '2026-12-10T18:06:50.616Z'])
  })
  it('stamps an entry no earlier than the newest one when it is added', () => {
    const dir = dirOf()
    appendFeed(dir, { ...entry(0, '2026-12-10T18:06:50.616Z') })
    const added = appendFeed(dir, { ...entry(0, '2026-12-10T18:06:50.230Z'), id: 'x-late' })
    assert.equal(added?.at, '2026-12-10T18:06:50.616Z')
    assert.equal(appendFeed(dir, { ...entry(0, '2026-12-10T18:08:00.000Z'), id: 'x-next' })?.at, '2026-12-10T18:08:00.000Z')
  })
  it('does not mind a line that is not an entry', () => {
    const dir = dirOf()
    appendFeed(dir, entry(0, '2026-12-10T18:06:50.616Z'))
    appendFileSync(join(dir, 'feed.jsonl'), 'not json\n')
    assert.equal(readFeed(dir).length, 1)
  })
})
