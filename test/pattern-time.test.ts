import { afterEach, describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startJudging, stopJudging, OutOfTime } from '../src/hooks/judging-time.ts'
import { patternReaches } from '../src/hooks/pattern-reach.ts'
import { linkedProgramNamed, matchedBy } from '../src/hooks/renamed-programs.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

afterEach(() => {
  stopJudging()
  mock.restoreAll()
})

const root = mkdtempSync(join(tmpdir(), 'pt-'))
const p = paths(join(root, 'st'))
const guarded = { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: false }
const work = join(root, 'work')
const empty = join(work, 'empty')
mkdirSync(empty, { recursive: true })
writeFileSync(join(work, 'plain'), '')
symlinkSync(join(work, 'plain'), join(work, 'a'.repeat(200)))
const canonical = (path: string): string => path

/** The deadline is passed after `checks` looks at it: what is read before then is in time. */
function deadlinePassesAfter(checks: number): void {
  let looked = -1
  mock.method(performance, 'now', () => {
    looked += 1
    return looked > checks ? 1e9 : 0
  })
  startJudging(1)
}

describe('each look at the deadline of the guard stops the reading that comes after it', () => {
  it('before a folder is read for the names a pattern stands for', () => {
    deadlinePassesAfter(0)
    assert.throws(() => matchedBy(`${empty}/*`, work), OutOfTime)
  })

  it('before each name of a folder is matched against the pattern, and the folder read does not hide it', () => {
    deadlinePassesAfter(1)
    assert.throws(() => matchedBy(`${work}/a*`, work), OutOfTime)
  })

  it('before a file that a word names is looked at as a link', () => {
    deadlinePassesAfter(0)
    assert.throws(() => linkedProgramNamed(['x', join(work, 'plain')], work, canonical), OutOfTime)
  })

  it('before a link is followed to what it leads to', () => {
    const followed: string[] = []
    deadlinePassesAfter(1)
    assert.throws(() => linkedProgramNamed(['x', join(work, 'a'.repeat(200))], work, (path) => (followed.push(path), path)), OutOfTime)
    assert.deepEqual(followed, [])
  })
})

describe('a pattern of many stars is matched in a time that does not grow with their number', () => {
  const took = (run: () => void): number => {
    const started = performance.now()
    run()
    return performance.now() - started
  }

  it('when it names a program, against a folder with a link of a long name', () => {
    for (const stars of [4, 400]) {
      const command = `foo ${'*a'.repeat(stars)}*b; ls`
      let reason: string | null = 'not judged'
      const ms = took(() => { reason = selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: work }, p, guarded) })
      assert.equal(reason, null)
      assert.ok(ms < 1000, `${stars} stars: ${Math.round(ms)} ms`)
    }
  })

  it('when it is a path that is written to, against the guarded paths', () => {
    for (const stars of [10, 1000]) {
      const pattern = `/${'**?'.repeat(stars)}Z`
      let reaches = true
      const ms = took(() => { reaches = patternReaches(pattern, ['/home/alice/.claude/scrum/state.txt'], []) })
      assert.equal(reaches, false)
      assert.ok(ms < 1000, `${stars} stars: ${Math.round(ms)} ms`)
    }
  })

  it('when a word of braces makes many long patterns, the matching looks at the deadline of the guard', () => {
    deadlinePassesAfter(5)
    assert.throws(() => patternReaches('/{*a,*b}', ['/home/alice/.claude/scrum/state.txt'], []), OutOfTime)
  })

  it('when a word of braces makes many long patterns, the line is judged within the time of the guard', () => {
    const alternatives = Array.from({ length: 200 }, () => '**?'.repeat(20)).join(',')
    const ms = took(() => selfGuardReason({ tool_name: 'Bash', tool_input: { command: `tee /{${alternatives}}Z` }, cwd: work }, p, guarded))
    assert.ok(ms < 4500, `${Math.round(ms)} ms`)
  })

  it('when a path has as many folders as a line may hold', () => {
    const ms = took(() => selfGuardReason({ tool_name: 'Bash', tool_input: { command: `rm /${'*/'.repeat(95_000)}x` }, cwd: work }, p, guarded))
    assert.ok(ms < 4500, `${Math.round(ms)} ms`)
  })

  it('when a word is very long, in the letters of a name, or as a pattern', () => {
    const ms = took(() => selfGuardReason({ tool_name: 'Bash', tool_input: { command: `echo ${'a'.repeat(120_000)}` }, cwd: work }, p, guarded))
    assert.ok(ms < 2000, `${Math.round(ms)} ms`)
    assert.doesNotThrow(() => patternReaches(`/${'a'.repeat(200_000)}*`, ['/home/alice/.claude/scrum/state.txt'], []))
  })

  it('when it is a path that a command writes to, as the guard judges the line', () => {
    const command = `echo x > /${'**?'.repeat(10)}Z; ls`
    const ms = took(() => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: work }, p, guarded))
    assert.ok(ms < 1000, `${Math.round(ms)} ms`)
  })
})

describe('an ordinary pattern reaches what it stands for, and nothing else', () => {
  const reaches = (pattern: string, target: string): boolean => patternReaches(pattern, [target], [])

  it('matches a star within one part, a double star across folders, a question mark and a class', () => {
    assert.equal(reaches('/h/s/*.ts', '/h/s/a.ts'), true)
    assert.equal(reaches('/h/s/*.ts', '/h/s/a.js'), false)
    assert.equal(reaches('/h/s/*.ts', '/h/s/d/a.ts'), false)
    assert.equal(reaches('/h/s/**/x', '/h/s/d/e/x'), true)
    assert.equal(reaches('/h/s/**/x', '/h/s/x'), true)
    assert.equal(reaches('/h/s/a?c', '/h/s/abc'), true)
    assert.equal(reaches('/h/s/a?c', '/h/s/ac'), false)
    assert.equal(reaches('/h/s/[ab]c', '/h/s/bc'), true)
    assert.equal(reaches('/h/s/[ab]c', '/h/s/cc'), false)
    assert.equal(reaches('/h/s/[a-c]c', '/h/s/zc'), true)
  })

  it('does not match a name that starts with a dot by a pattern that starts with a wildcard', () => {
    assert.equal(reaches('/h/s/*', '/h/s/.hidden'), false)
    assert.equal(reaches('/h/s/.*', '/h/s/.hidden'), true)
    assert.equal(reaches('/h/s/?x', '/h/s/.x'), false)
  })

  it('takes a folder above a guarded path for reaching it', () => {
    assert.equal(reaches('/h/*', '/h/s/config.json'), true)
    assert.equal(reaches('/g/*', '/h/s/config.json'), false)
  })
})
