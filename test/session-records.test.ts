import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { parseRecordText, parseSessionFile, readSessionRecords } from '../src/adapters/claude-code/sessions.ts'
import { aggregateMembers } from '../src/team/state.ts'

const record = { pid: 123, sessionId: 'abc', name: 'SWE3', status: 'busy', statusUpdatedAt: Date.parse('2026-10-08T05:00:00.000Z'), nameSince: null }

describe('parseRecordText', () => {
  it('reads a whole record', () => {
    assert.deepEqual(parseRecordText(JSON.stringify(record)), record)
  })

  it('ignores the old tail an in-place overwrite leaves behind', () => {
    assert.deepEqual(parseRecordText(`${JSON.stringify(record)}}`), record)
    assert.deepEqual(parseRecordText(`${JSON.stringify(record)}"x":1}`), record)
  })

  it('is not fooled by braces, quotes and escapes inside a string', () => {
    const odd = { ...record, name: 'a}"b\\', cwd: '{"' }
    assert.deepEqual(parseRecordText(`${JSON.stringify(odd)}}}`), odd)
  })

  it('refuses a record that is cut short, empty, or not an object', () => {
    assert.equal(parseRecordText(JSON.stringify(record).slice(0, -3)), null)
    assert.equal(parseRecordText(''), null)
    assert.equal(parseRecordText('[1]'), null)
    assert.equal(parseRecordText('{"a":}'), null)
  })
})

describe('a session record with a stray tail', () => {
  it('still makes the member show its state, not unknown', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessions-'))
    try {
      writeFileSync(join(dir, '123.json'), `${JSON.stringify(record)}}`)
      writeFileSync(join(dir, '124.json'), '{"pid":')
      const signals = readSessionRecords(dir).flatMap((one) => {
        const signal = parseSessionFile(one, () => true)
        return signal === null ? [] : [signal]
      })
      assert.equal(aggregateMembers(signals, ['SWE3'])[0]?.state, 'busy')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
