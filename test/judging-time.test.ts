import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkTime, OutOfTime, startJudging, stopJudging } from '../src/hooks/judging-time.ts'
import { linkedProgramNamed } from '../src/hooks/renamed-programs.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

afterEach(() => stopJudging())

const root = mkdtempSync(join(tmpdir(), 'jt-'))
const p = paths(join(root, 'st'))
const guarded = { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: false }
/** Folders with many links, each of which leads to a plain file through a long chain of links: every link is slow to follow, and the counts of the guard are not passed. */
const FOLDERS = 64
const LINKS = 1024
const HOPS = 30
const work = join(root, 'slow')
const chain = join(root, 'chain')
mkdirSync(chain, { recursive: true })
writeFileSync(join(chain, 'c0'), '')
for (let hop = 1; hop <= HOPS; hop += 1) symlinkSync(join(chain, `c${hop - 1}`), join(chain, `c${hop}`))
for (let folder = 0; folder < FOLDERS; folder += 1) {
  mkdirSync(join(work, `d${folder}`), { recursive: true })
  for (let link = 0; link < LINKS; link += 1) symlinkSync(join(chain, `c${HOPS}`), join(work, `d${folder}`, `l${link}`))
}
const canonical = (path: string): string => path

describe('the deadline of the guard', () => {
  it('stops the reading of a folder and the following of a link once it has passed', () => {
    assert.doesNotThrow(() => checkTime())
    startJudging(-1)
    assert.throws(() => checkTime(), OutOfTime)
    assert.throws(() => linkedProgramNamed(['x', 'd0/*'], work, canonical), OutOfTime)
    assert.throws(() => linkedProgramNamed(['x', join(work, 'd0', 'l0')], work, canonical), OutOfTime)
  })

  it('does not stop a reading outside a call, or one that is in time', () => {
    assert.deepEqual(linkedProgramNamed(['x', 'd0/*'], work, canonical), ['x', 'd0/*'])
    startJudging(60_000)
    assert.deepEqual(linkedProgramNamed(['x', 'd0/l0'], work, canonical), ['x', 'd0/l0'])
  })

  it('refuses a line that needs more time than the guard has, with slow links inside the counts of the guard', () => {
    const patterns = Array.from({ length: FOLDERS }, (_, folder) => `d${folder}/*`).join(' ')
    for (const line of [`foo ${patterns}; ls`, `${Array.from({ length: FOLDERS }, (_, folder) => `d${folder}/* x`).join('; ')}; ls`]) {
      const started = performance.now()
      const reason = selfGuardReason({ tool_name: 'Bash', tool_input: { command: line }, cwd: work }, p, guarded)
      const took = performance.now() - started
      assert.match(String(reason), /in the time a hook has/, line)
      assert.match(String(reason), /write the path out/, line)
      assert.ok(took < 4500, `${Math.round(took)} ms`)
    }
  })

  it('is not outlasted by the matching of one name with one pattern, however many stars it has', () => {
    const names = join(root, 'names')
    mkdirSync(names, { recursive: true })
    symlinkSync(join(chain, 'c0'), join(names, 'a'.repeat(200)))
    // The second needs no link and no file: it is matched with the guard's own paths.
    for (const line of [`foo ${'*a'.repeat(30)}*b`, `cat /${'**?'.repeat(30)}zq`]) {
      const started = performance.now()
      assert.equal(selfGuardReason({ tool_name: 'Bash', tool_input: { command: line }, cwd: names }, p, guarded), null, line)
      const took = performance.now() - started
      assert.ok(took < 1500, `${Math.round(took)} ms`)
    }
  })

  it('judges an ordinary line in a small folder as before', () => {
    const small = join(root, 'small')
    mkdirSync(small, { recursive: true })
    writeFileSync(join(small, 'a.txt'), '')
    for (const line of ['ls *', 'cat a.txt', 'foo ./*.txt; ls']) assert.equal(selfGuardReason({ tool_name: 'Bash', tool_input: { command: line }, cwd: small }, p, guarded), null, line)
  })
})
