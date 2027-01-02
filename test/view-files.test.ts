import assert from 'node:assert/strict'
import { chmodSync, linkSync, mkdtempSync, openSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { pathProblem, type Entry, type FileFacts } from '../src/trust/ownership.ts'
import { pruneViewFiles, readViewFile, VIEW_FILES, writeViewFile, type FolderCheck } from '../src/view/files.ts'

const ME = process.getuid?.() ?? 0

/** Every folder on the way is root's and closed to others, but for what is named. */
const checkOf = (named: Readonly<Record<string, Entry>> = {}): FolderCheck => {
  const facts: FileFacts = { entry: (path) => named[path] ?? { uid: 0, mode: 0o755, kind: 'folder' }, linkTarget: () => '', names: () => [] }
  return (folder, owners) => pathProblem(folder, facts, owners)
}

const folder = (): string => mkdtempSync(join(tmpdir(), 'scrum-copy-'))
const fileIn = (dir: string): string => join(dir, VIEW_FILES.settings.file)
const problemOf = (dir: string, owner = ME, check = checkOf()): string => {
  const read = readViewFile(dir, 'settings', owner, check)
  return 'problem' in read ? read.problem : ''
}

/** Opens as the reader does, and then lets `after` replace the file the opening has got. */
function openThen(after: (opening: number) => void): { readonly open: (path: string) => number; readonly openings: () => number } {
  let count = 0
  const open = (path: string): number => {
    const descriptor = openSync(path, 'r')
    count += 1
    after(count)
    return descriptor
  }
  return { open, openings: () => count }
}

describe('the copies of older programs', () => {
  it('are removed but for the newest of each name, which the program before wrote', () => {
    const dir = folder()
    const made = (name: string, minutes: number): string => {
      const path = join(dir, name)
      writeFileSync(path, 'x')
      const then = new Date(Date.now() - minutes * 60_000)
      utimesSync(path, then, then)
      return name
    }
    // Those of this program are the oldest by their times, and stay all the same.
    const own = Object.values(VIEW_FILES).map(({ file }) => made(file, 90))
    const before = [made('settings-aaaaaaaaaaaa.json', 5), made('board-aaaaaaaaaaaa.json', 5)]
    for (const name of ['settings-bbbbbbbbbbbb.json', 'board-bbbbbbbbbbbb.json', 'settings-cccccccccccc.json']) made(name, 60)
    const others = [made('settings.json', 60), made('board-abc.json', 60), made('notes-bbbbbbbbbbbb.json', 60), made('settings-bbbbbbbbbbbb.json.1.tmp', 60)]
    pruneViewFiles(dir)
    assert.deepEqual(readdirSync(dir).toSorted(), [...own, ...before, ...others].toSorted())
  })
})

describe('the files of the copy', () => {
  it('is read as it was written, and readable by the group and no other', () => {
    const dir = folder()
    assert.equal(writeViewFile(dir, 'settings', { members: ['Alice'] }), 'written')
    assert.deepEqual(readViewFile(dir, 'settings', ME, checkOf()), { value: { members: ['Alice'] } })
    assert.equal(statSync(fileIn(dir)).mode & 0o777, 0o640)
    assert.equal(writeViewFile(dir, 'settings', { members: ['Alice'] }), 'unchanged')
    assert.deepEqual(readdirSync(dir), [VIEW_FILES.settings.file])
  })

  it('is not replaced by a value that is longer than the file may be', () => {
    const dir = folder()
    writeViewFile(dir, 'settings', ['kept'])
    assert.equal(writeViewFile(dir, 'settings', 'x'.repeat(VIEW_FILES.settings.limit)), 'too long')
    assert.deepEqual(readViewFile(dir, 'settings', ME, checkOf()), { value: ['kept'] })
  })

  it('is taken only as the account of the harness alone can have written it', () => {
    const cases: Readonly<Record<string, (dir: string) => void>> = {
      'not there': () => undefined,
      'a link': (dir) => (writeFileSync(join(dir, 'other'), '{}'), symlinkSync(join(dir, 'other'), fileIn(dir))),
      'a second name': (dir) => (writeFileSync(fileIn(dir), '{}'), linkSync(fileIn(dir), join(dir, 'other'))),
      'open to the group': (dir) => (writeFileSync(fileIn(dir), '{}'), chmodSync(fileIn(dir), 0o660)),
      'open to others': (dir) => (writeFileSync(fileIn(dir), '{}'), chmodSync(fileIn(dir), 0o646)),
      'too long': (dir) => writeFileSync(fileIn(dir), `{}${' '.repeat(VIEW_FILES.settings.limit)}`, { mode: 0o640 }),
      'not JSON': (dir) => writeFileSync(fileIn(dir), '{"secret-looking":', { mode: 0o640 }),
    }
    for (const [what, make] of Object.entries(cases)) {
      const dir = folder()
      make(dir)
      const problem = problemOf(dir)
      assert.ok(problem.includes(fileIn(dir)), what)
      assert.ok(!problem.includes('secret-looking'), what)
    }
  })

  it('is not taken from a file of another account', () => {
    const dir = folder()
    writeViewFile(dir, 'settings', {})
    assert.match(problemOf(dir, ME + 1), /alone can have written/)
  })

  it('is opened again when it was replaced between the opening and the look at it', () => {
    const dir = folder()
    writeViewFile(dir, 'settings', ['before'])
    const { open, openings } = openThen((opening) => {
      if (opening === 1) writeViewFile(dir, 'settings', ['after'])
    })
    assert.deepEqual(readViewFile(dir, 'settings', ME, checkOf(), open), { value: ['after'] })
    assert.equal(openings(), 2)
  })

  it('is given up on when it is replaced at every opening, which is not said to be another account\'s doing', () => {
    const dir = folder()
    writeViewFile(dir, 'settings', [0])
    const { open, openings } = openThen((opening) => writeViewFile(dir, 'settings', [opening]))
    const read = readViewFile(dir, 'settings', ME, checkOf(), open)
    assert.deepEqual(read, { problem: `${fileIn(dir)} is replaced faster than it can be read` })
    assert.ok(openings() > 1 && openings() < 20)
  })

  it('is not taken from a folder that another account could change, or from below one', () => {
    const dir = folder()
    writeViewFile(dir, 'settings', {})
    for (const entry of [{ uid: ME + 1, mode: 0o750, kind: 'folder' }, { uid: ME, mode: 0o770, kind: 'folder' }] as const) {
      assert.notEqual(problemOf(dir, ME, checkOf({ [dir]: entry })), '', JSON.stringify(entry))
    }
    assert.equal(problemOf(dir, ME, checkOf({ [dir]: { uid: ME, mode: 0o2750, kind: 'folder' } })), '')
  })

  it('leaves no file of its own making when it is written over one left behind', () => {
    const dir = folder()
    writeFileSync(`${fileIn(dir)}.${process.pid}.tmp`, 'left')
    writeViewFile(dir, 'settings', {})
    assert.equal(readFileSync(fileIn(dir), 'utf8'), '{}\n')
    assert.deepEqual(readdirSync(dir), [VIEW_FILES.settings.file])
  })
})
