import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { endWatch, WATCH_RESTART_EXIT, WATCH_WAKE_EXIT } from '../src/watch-exit.ts'

/** A source tree with one file whose time is `at`. */
function sourceChangedAt(at: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'scrum-watch-exit-'))
  mkdirSync(join(dir, 'talk'))
  const file = join(dir, 'talk', 'a.ts')
  writeFileSync(file, 'export {}\n')
  utimesSync(file, new Date(at), new Date(at))
  return dir
}

describe('how a watch command ends', () => {
  const startedAt = Date.parse('2026-11-29T12:00:00Z')
  const written: string[] = []
  const write = (text: string): number => written.push(text)

  it('exits 75 when the source changed since it started and there is nothing to wake for, so that it is started again with the new code', () => {
    assert.equal(WATCH_RESTART_EXIT, 75)
    assert.equal(endWatch(null, sourceChangedAt(startedAt + 1000), startedAt, write), 75)
  })

  it('exits 0 when the source did not change: nothing to wake for and nothing to start again', () => {
    assert.equal(endWatch(null, sourceChangedAt(startedAt - 1000), startedAt, write), 0)
    assert.equal(endWatch(null, join(tmpdir(), 'scrum-no-such-source'), startedAt, write), 0)
  })

  it('writes the text and exits 2 when a message woke it, even when the source changed meanwhile', () => {
    written.length = 0
    assert.equal(WATCH_WAKE_EXIT, 2)
    assert.equal(endWatch('a message', sourceChangedAt(startedAt + 1000), startedAt, write), 2)
    assert.equal(endWatch('another', sourceChangedAt(startedAt - 1000), startedAt, write), 2)
    assert.deepEqual(written, ['a message', 'another'])
  })

  it('writes nothing when it only ends', () => {
    written.length = 0
    endWatch(null, sourceChangedAt(startedAt + 1000), startedAt, write)
    assert.deepEqual(written, [])
  })
})
