import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { paths } from '../src/store.ts'
import { clearTaken, MOST_NOTES, notesToRead, seenAt } from '../src/team/drop-folder.ts'
import { noteOfThisMachine } from '../src/tickets/remote-send.ts'

function folder(count: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'scrum-notes-'))
  for (let n = 0; n < count; n += 1) {
    const path = join(dir, `n${n}.json`)
    writeFileSync(path, '{}')
    utimesSync(path, 1000 + n, 1000 + n)
  }
  return dir
}

function read(dir: string, most = 3): { readonly names: readonly string[]; readonly isOver: boolean; readonly said: readonly string[] } {
  const said: string[] = []
  return { ...notesToRead(dir, (text) => said.push(text), most), said }
}

describe('the notes of a drop folder', () => {
  it('is read whole while it holds no more than one reading takes, with nothing said', () => {
    const { names, isOver, said } = read(folder(3))
    assert.deepEqual([[...names].toSorted(), isOver, said], [['n0.json', 'n1.json', 'n2.json'], false, []])
    assert.ok(MOST_NOTES >= 100)
  })

  it('takes the newest and the oldest when there are more, says so, and removes none', () => {
    const dir = folder(5)
    const { names, isOver, said } = read(dir)
    assert.deepEqual([names, isOver], [['n4.json', 'n3.json', 'n0.json'], true])
    assert.match(said.join(), /holds 5 notes: the newest and the oldest, 3 in all, are read, and the rest wait/)
    assert.equal(readdirSync(dir).length, 5)
  })

  it('gives no place to a folder put there', () => {
    const dir = folder(3)
    mkdirSync(join(dir, 'a-folder.json'))
    assert.deepEqual([read(dir).isOver, read(dir).names.length], [false, 3])
  })

  it('does not remove a note that was written again after it was looked at', () => {
    const dir = folder(3)
    const taken = ['n0.json', 'n1.json', 'n2.json'].map((file) => ({ file, note: null, seen: seenAt(join(dir, file)) }))
    writeFileSync(join(dir, 'next'), '{"new":1}')
    renameSync(join(dir, 'next'), join(dir, 'n1.json'))
    utimesSync(join(dir, 'n2.json'), 5000, 5000)
    assert.deepEqual(clearTaken<{ name: string }>(dir, taken, () => ''), [])
    assert.deepEqual(readdirSync(dir).toSorted(), ['n1.json', 'n2.json'])
  })

  it('is nothing when the folder is not there', () => {
    assert.deepEqual(read(join(tmpdir(), 'scrum-no-such-folder')), { names: [], isOver: false, said: [] })
  })
})

describe('a harness that reads the drop folders as the user of the team', () => {
  it('leaves a shell note that it does not take, which may be its own and in use', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-drop-user-')))
    mkdirSync(p.dropShellRuns, { recursive: true })
    writeFileSync(join(p.dropShellRuns, 'mine.json'), JSON.stringify({ sessionId: 'sid-1', name: 'app-42', pid: process.pid, run: { since: new Date().toISOString(), command: 'make' } }))
    noteOfThisMachine({ ...p, isDropUser: true }, new Date())
    assert.deepEqual(readdirSync(p.dropShellRuns), ['mine.json'])
    noteOfThisMachine(p, new Date())
    assert.deepEqual(readdirSync(p.dropShellRuns), [])
  })

  it('clears nothing out of one that holds more than a reading takes, which the harness that owns it does', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-drop-user-')))
    mkdirSync(p.dropAuthRefusals, { recursive: true })
    for (let n = 0; n <= MOST_NOTES; n += 1) writeFileSync(join(p.dropAuthRefusals, `n${n}.json`), '{}')
    noteOfThisMachine({ ...p, isDropUser: true }, new Date(), -2)
    assert.equal(readdirSync(p.dropAuthRefusals).length, MOST_NOTES + 1)
    noteOfThisMachine(p, new Date(), -2)
    assert.equal(readdirSync(p.dropAuthRefusals).length, 1)
  })
})
