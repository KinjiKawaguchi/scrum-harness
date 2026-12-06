import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeDefinition } from '../src/talk/store.ts'

const dir = (): string => mkdtempSync(join(tmpdir(), 'scrum-definition-once-'))
const OLD = new Date('2026-01-01T00:00:00Z')

describe('keeping the definition the node hands with every view', () => {
  it('leaves a file that holds the same version and the same document as it is', () => {
    const d = dir()
    const path = join(d, 'definitions', '4.json')
    writeDefinition(d, 4, { body: { version: 4 }, signature: 'x' })
    utimesSync(path, OLD, OLD)
    for (let again = 0; again < 3; again += 1) writeDefinition(d, 4, { body: { version: 4 }, signature: 'x' })
    assert.equal(statSync(path).mtime.getTime(), OLD.getTime())
  })

  it('writes again when the file holds something else under that version, and for a document that differs', () => {
    const d = dir()
    const path = join(d, 'definitions', '4.json')
    writeDefinition(d, 4, { signature: 'x' })
    writeFileSync(path, '{"edited":true}\n')
    utimesSync(path, OLD, OLD)
    writeDefinition(d, 4, { signature: 'x' })
    assert.equal(readFileSync(path, 'utf8'), '{"signature":"x"}\n')
    assert.notEqual(statSync(path).mtime.getTime(), OLD.getTime())
    writeDefinition(d, 4, { signature: 'y' })
    assert.equal(readFileSync(path, 'utf8'), '{"signature":"y"}\n')
  })

  it('still keeps only the newest version', () => {
    const d = dir()
    writeDefinition(d, 3, { v: 3 })
    writeDefinition(d, 4, { v: 4 })
    writeDefinition(d, 4, { v: 4 })
    assert.deepEqual([existsSync(join(d, 'definitions', '3.json')), existsSync(join(d, 'definitions', '4.json'))], [false, true])
  })
})
